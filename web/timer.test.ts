import { afterEach, expect, test, vi } from "vitest";
import type { Session } from "../core/schema.ts";
import { isResumable, type SessionDoc, skip } from "./session.ts";
import {
  applyEdit,
  applyStep,
  beepsAt,
  clockText,
  closesAt,
  countsTo,
  loadTimer,
  logSets,
  saveTimer,
  shiftRest,
  startWork,
  stepAt,
  stopWork,
  type Run,
  type Timer,
  timerLabel,
} from "./timer.ts";

afterEach(() => vi.unstubAllGlobals());

const set = { value: 30, weightKg: null };
type Log = Session["exercises"][number]["log"];
const session = (logs: Record<string, Log>, restSec = 60) =>
  ({
    startedAt: 7,
    exercises: Object.entries(logs).map(([exerciseId, log]) => ({ exerciseId, restSec, log })),
  }) as Session;

const work = (perSide = false) => startWork({ exerciseId: "plank", index: 1, seconds: 30, weightKg: null, side: perSide ? 1 : null }, 0);
const rest = (endsAt: number): Timer => ({ kind: "rest", endsAt });

test("a countdown leads in for 5 s, then logs its seconds at zero", () => {
  const timer = work();
  expect([timerLabel(timer, 4_999), countsTo(timer, 4_999)]).toEqual(["Get ready", 5_000]);
  expect([timerLabel(timer, 5_000), countsTo(timer, 5_000)]).toEqual(["Set 2", 35_000]);
  expect(stepAt(timer, 34_999)).toBeUndefined();
  expect(stepAt(timer, 99_000)).toEqual({ at: 35_000, seconds: 30 });
});

test("a per-side countdown runs right after another lead-in, then logs once", () => {
  const first = work(true);
  expect(timerLabel(first, 6_000)).toBe("Set 2, left side");
  const second = stepAt(first, 35_100)!.timer!;
  expect(second).toEqual({ ...first, side: 2, startsAt: 40_000 });
  expect(timerLabel(second, 41_000)).toBe("Set 2, right side");
  expect(stepAt(second, 70_000)).toEqual({ at: 70_000, seconds: 30 });
});

test("with one side checked, the other side's run logs the set", () => {
  const start = (side: 1 | 2) =>
    startWork({ exerciseId: "plank", index: 1, seconds: 30, weightKg: null, side, otherDone: side === 1 }, 0);
  expect(timerLabel(start(1), 6_000)).toBe("Set 2, left side");
  expect(timerLabel(start(2), 6_000)).toBe("Set 2, right side");
  for (const side of [1, 2] as const) {
    expect(stepAt(start(side), 35_000)).toEqual({ at: 35_000, seconds: 30 });
    expect(stopWork(start(side), 17_900)).toEqual({ at: 17_900, seconds: 12 });
  }
});

test("stop logs whole seconds; right then runs as long as left", () => {
  expect(stopWork(work(), 17_900)).toEqual({ at: 17_900, seconds: 12 });
  expect(stopWork(work(), 36_000)).toEqual({ at: 35_000, seconds: 30 });
  expect(stopWork(work(true), 17_900)).toEqual({
    at: 17_900,
    timer: { ...work(true), side: 2, seconds: 12, startsAt: 22_900 },
  });
});

test("stop in a lead-in or in the first second cancels", () => {
  expect(stopWork(work(), 3_000)).toEqual({ at: 3_000 });
  expect(stopWork(work(true), 5_999)).toEqual({ at: 5_999 });
  expect(stopWork({ ...work(true), side: 2 }, 3_000)).toEqual({ at: 3_000 });
});

test("rest shifts by 15 s and ends when shifted past zero", () => {
  expect(shiftRest(20_000, 15, 0)).toEqual(rest(35_000));
  expect(shiftRest(20_000, -15, 0)).toEqual(rest(5_000));
  expect(shiftRest(15_000, -15, 0)).toBeUndefined();
});

const docOf = (body: Session, updatedAt = 0) => ({ updatedAt, body }) as SessionDoc;

test("a check starts rest, or ends it when the exercise has none or no set is open", () => {
  const after = (logs: Record<string, Log>, log: Log, restSec?: number) =>
    logSets({ doc: docOf(session(logs, restSec)), timer: rest(5) }, "row", log, 1_000).timer;
  expect(after({ row: [null, null] }, [set, null])).toEqual(rest(61_000));
  expect(after({ row: [null, null] }, [set, null], 0)).toBeUndefined();
  expect(after({ row: [set, null] }, [set, set])).toBeUndefined();
  expect(after({ row: [set, null], plank: [null] }, [set, set])).toEqual(rest(61_000));
});

test("uncheck, Add and Remove set keep the rest", () => {
  const doc = docOf(session({ row: [set, null] }));
  const after = (log: Log) => logSets({ doc, timer: rest(5) }, "row", log, 1_000).timer;
  expect(after([null, null])).toEqual(rest(5));
  expect(after([set, null, null])).toEqual(rest(5));
  expect(after([set])).toEqual(rest(5));
});

test("a countdown outlives changes to other sets only", () => {
  const timer = work();
  const doc = docOf(session({ plank: [null, null], row: [null, null] }));
  const after = (exerciseId: string, log: Log) => logSets({ doc, timer }, exerciseId, log, 1_000).timer;
  expect(after("row", [set, null])).toBe(timer);
  expect(after("plank", [set, null])).toBe(timer);
  expect(after("plank", [null, set])).toEqual(rest(61_000));
  expect(after("plank", [null])).toBeUndefined();
});

test("a swap or skip stops the countdown of its own exercise only, and logs nothing", () => {
  const before = session({ plank: [null, null], row: [null] });
  const edit = (body: Session) => applyEdit({ doc: docOf(before), timer: work() }, body, 1_000);
  expect(edit(skip(before, "row")).timer).toEqual(work());
  expect(edit(skip(before, "plank"))).toEqual({ doc: docOf(skip(before, "plank"), 1_000), timer: undefined });
  expect(edit(session({ other: [null, null], row: [null] })).timer).toBeUndefined();
});

test("a rest outlives a swap or skip, unless no set stays open", () => {
  const before = session({ plank: [set, null], row: [null] });
  const edit = (body: Session) => applyEdit({ doc: docOf(before), timer: rest(5) }, body, 1_000).timer;
  const one = skip(before, "row");
  expect(edit(one)).toEqual(rest(5));
  expect(edit(skip(one, "plank"))).toBeUndefined();
});

test("a check starts no rest when only skipped sets stay open", () => {
  const doc = docOf(skip(session({ row: [null], plank: [null] }), "plank"));
  expect(logSets({ doc, timer: undefined }, "row", [set], 1_000).timer).toBeUndefined();
});

test("before the first set, a swap or skip keeps the session resumable for 12 hours", () => {
  const open = session({ plank: [null] });
  const resumable = (body: Session, now: number, timer?: Timer) => isResumable(docOf(body, 7_000), !!timer, now);
  const later = 7_000 + 12 * 3_600_000;
  expect(resumable(open, 7_000)).toBe(false);
  for (const body of [skip(open, "plank"), { ...open, swaps: [{ from: "row", to: "plank" }] }]) {
    expect(resumable(body, later - 1)).toBe(true);
    expect(resumable(body, later)).toBe(false);
    expect(resumable(body, later, rest(later + 1))).toBe(true);
  }
  expect(resumable(session({ plank: [set] }), later)).toBe(true);
});

/** As the app does on open: one step per render, then the idle check. */
function openAt(run: Run, now: number) {
  for (let step; (step = run.timer && stepAt(run.timer, now)); ) run = applyStep(run, step);
  return { ...run, finishedAt: closesAt(run, now) };
}

test("a countdown that ended while the app was closed logs its set, then the idle check runs", () => {
  const body = session({ plank: [null, null] });
  const doc = { id: "session:x", kind: "session", updatedAt: 0, body } as SessionDoc;
  const run = { doc, timer: work(true) };
  // Left ends at 35 s, right at 70 s.
  const minuteLater = openAt(run, 130_000);
  expect(minuteLater.doc).toMatchObject({ updatedAt: 70_000, body: { exercises: [{ log: [null, set] }] } });
  expect(minuteLater).toMatchObject({ timer: undefined, finishedAt: undefined });
  expect(openAt(run, 80_000).timer).toEqual(rest(130_000));

  const hours = 3_600_000;
  expect(openAt(run, 13 * hours).finishedAt).toBe(70_000);
  expect(openAt({ doc, timer: undefined }, 13 * hours).finishedAt).toBeUndefined();
  expect(closesAt({ doc: minuteLater.doc, timer: rest(14 * hours) }, 13 * hours)).toBeUndefined();
});

test("the weight of a countdown reaches the log, after one run or both sides", () => {
  const doc = docOf(session({ plank: [null, null] }));
  for (const perSide of [false, true]) {
    const run = openAt({ doc, timer: { ...work(perSide), weightKg: 12.5 } }, 80_000);
    expect(run.doc.body.exercises[0]!.log).toEqual([null, { value: 30, weightKg: 12.5 }]);
  }
});

test("12 hours after the last change a session closes", () => {
  const run = { doc: docOf(session({ plank: [null, set] }), 7_000), timer: undefined };
  const later = 7_000 + 12 * 3_600_000;
  expect(closesAt(run, later - 1)).toBeUndefined();
  expect(closesAt(run, later)).toBe(7_000);
});

test("one beep at the start of a run, two at zero, none when late", () => {
  const timer = work();
  expect(beepsAt(timer, 4_900, 5_100)).toBe(1);
  expect(beepsAt(timer, 5_100, 5_300)).toBe(0);
  expect(beepsAt(timer, 4_900, 7_100)).toBe(0);
  expect(beepsAt(timer, 34_900, 35_100)).toBe(2);
  expect(beepsAt(timer, 34_900, 37_100)).toBe(0);
  expect(beepsAt(rest(5_000), 4_900, 4_950)).toBe(0);
  expect(beepsAt(rest(5_000), 4_900, 5_000)).toBe(2);
});

test.each([
  [-3, "0:00"],
  [5, "0:05"],
  [1450.9, "24:10"],
  [3850, "1:04:10"],
])("%d s reads %s", (seconds, text) => {
  expect(clockText(seconds)).toBe(text);
});

test("a stored timer comes back for its own session and an open set only", () => {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
  const open = session({ plank: [null, null] });
  expect(loadTimer(open)).toBeUndefined();
  saveTimer(open, work());
  expect(loadTimer(open)).toEqual(work());
  const left = { ...work(true), otherDone: true };
  saveTimer(open, left);
  expect(loadTimer(open)).toEqual(left);
  saveTimer(open, { ...left, weightKg: 12.5 });
  expect(loadTimer(open)).toEqual({ ...left, weightKg: 12.5 });
  const { weightKg: _, ...older } = work();
  saveTimer(open, older as Timer);
  expect(loadTimer(open), "saved before weights").toEqual(work());
  expect(loadTimer(undefined)).toBeUndefined();
  expect(loadTimer({ ...open, startedAt: 8 })).toBeUndefined();
  expect(loadTimer(session({ plank: [null, set] }))).toBeUndefined();
  expect(loadTimer(session({ plank: [null] }))).toBeUndefined();
  expect(loadTimer(skip(open, "plank"))).toBeUndefined();
  items.set("timer", '{"startedAt":7,"timer":{"kind":"rest"}}');
  expect(loadTimer(open)).toBeUndefined();
  saveTimer(open, undefined);
  expect(items.size).toBe(0);
});

test("blocked storage gives no timer and no error", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
  const open = session({ plank: [null, null] });
  saveTimer(open, work());
  saveTimer(open, undefined);
  expect(loadTimer(open)).toBeUndefined();
});

/** A fresh module: it keeps its context between calls. */
async function withAudio() {
  vi.resetModules();
  const contexts: FakeAudio[] = [];
  const beeps: { disconnect: ReturnType<typeof vi.fn> }[] = [];
  class FakeAudio {
    state = "suspended";
    currentTime = 0;
    destination = {};
    constructor() {
      contexts.push(this);
    }
    resume = vi.fn(async () => {});
    suspend = vi.fn(async () => {});
    close = vi.fn(() => Promise.reject(new Error("closed")));
    createOscillator() {
      const beep = { frequency: {}, connect() {}, start() {}, stop() {}, disconnect: vi.fn() };
      beeps.push(beep);
      return beep;
    }
  }
  vi.stubGlobal("AudioContext", FakeAudio);
  const sound = await import("./timer.ts");
  return { ...sound, contexts, beeps };
}

test("before the first tap sound is off; a tap makes a context, which gets a second to start", async () => {
  const { isSoundOff, unlockSound, contexts } = await withAudio();
  expect(isSoundOff(0)).toBe(true);
  unlockSound(0);
  expect(isSoundOff(999)).toBe(false);
  unlockSound(999);
  expect(contexts).toHaveLength(1);
  expect(isSoundOff(1_000)).toBe(true);
});

test.each(["suspended", "interrupted", "running"])("a tap replaces a context that says %s while its clock stands still", async (state) => {
  const { isSoundOff, unlockSound, signal, contexts, beeps } = await withAudio();
  unlockSound(0);
  Object.assign(contexts[0]!, { state: "running", currentTime: 5 });
  expect(isSoundOff(5_000)).toBe(false);
  contexts[0]!.state = state;
  expect(isSoundOff(5_999)).toBe(false);
  if (state !== "running") signal(2, 5_999);
  expect(beeps).toHaveLength(0);
  expect(isSoundOff(6_000)).toBe(true);
  signal(2, 6_000);
  expect(beeps).toHaveLength(0);
  unlockSound(6_000);
  expect(contexts).toHaveLength(2);
  expect(contexts[0]!.close).toHaveBeenCalledOnce();
  expect(contexts[1]!.resume).toHaveBeenCalledOnce();
  Object.assign(contexts[1]!, { state: "running", currentTime: 0.2 });
  expect(isSoundOff(7_500)).toBe(false);
  signal(2, 7_500);
  expect(beeps).toHaveLength(2);
});

test("a tap keeps a context whose clock moves, however long ago the last look", async () => {
  const { unlockSound, contexts } = await withAudio();
  unlockSound(0);
  Object.assign(contexts[0]!, { state: "running", currentTime: 60 });
  unlockSound(60_000);
  expect(contexts).toHaveLength(1);
});

test("a return to the front gives the context another second", async () => {
  const { isSoundOff, resumeSound, unlockSound, contexts } = await withAudio();
  unlockSound(0);
  resumeSound(60_000);
  expect(isSoundOff(60_999)).toBe(false);
  expect(isSoundOff(61_000)).toBe(true);
  expect(contexts[0]!.resume).toHaveBeenCalledTimes(2);
});

test("after a return a stopped clock gets one restart without a tap, then the notice", async () => {
  const { isSoundOff, restartSound, resumeSound, unlockSound, contexts } = await withAudio();
  unlockSound(0);
  const [audio] = contexts as [(typeof contexts)[0]];
  Object.assign(audio, { state: "running", currentTime: 5 });
  restartSound(5_000);
  expect(audio.suspend, "the clock moves").not.toHaveBeenCalled();
  resumeSound(60_000);
  audio.resume.mockClear();
  restartSound(60_999);
  expect(audio.suspend).not.toHaveBeenCalled();
  restartSound(61_000);
  await vi.waitFor(() => expect(audio.resume).toHaveBeenCalledOnce());
  expect(audio.suspend).toHaveBeenCalledOnce();
  expect(isSoundOff(61_999)).toBe(false);
  expect(isSoundOff(62_000)).toBe(true);
  restartSound(63_000);
  expect(audio.suspend, "one try").toHaveBeenCalledOnce();
  resumeSound(70_000);
  restartSound(71_000);
  expect(audio.suspend, "one per return").toHaveBeenCalledTimes(2);
  expect(contexts).toHaveLength(1);
});

test("a beep on a clock that has just stopped is dropped", async () => {
  vi.useFakeTimers();
  try {
    const { unlockSound, signal, contexts, beeps } = await withAudio();
    unlockSound(0);
    contexts[0]!.state = "running";
    signal(1, 500);
    vi.advanceTimersByTime(999);
    expect(beeps[0]!.disconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(beeps[0]!.disconnect).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("without Web Audio sound is never off", async () => {
  vi.resetModules();
  vi.stubGlobal("AudioContext", undefined);
  const { isSoundOff, unlockSound } = await import("./timer.ts");
  unlockSound(0);
  expect(isSoundOff(5_000)).toBe(false);
});
