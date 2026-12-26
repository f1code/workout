import { afterEach, expect, test, vi } from "vitest";
import type { Session } from "../core/schema.ts";
import type { SessionDoc } from "./session.ts";
import {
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
  timerAfterLog,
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

const work = (perSide = false) => startWork({ exerciseId: "plank", index: 1, seconds: 30 }, perSide, 0);
const rest = (endsAt: number): Timer => ({ kind: "rest", endsAt });

test("a countdown leads in for 5 s, then logs its seconds at zero", () => {
  const timer = work();
  expect([timerLabel(timer, 4_999), countsTo(timer, 4_999)]).toEqual(["Get ready", 5_000]);
  expect([timerLabel(timer, 5_000), countsTo(timer, 5_000)]).toEqual(["Set 2", 35_000]);
  expect(stepAt(timer, 34_999)).toBeUndefined();
  expect(stepAt(timer, 99_000)).toEqual({ at: 35_000, seconds: 30 });
});

test("a per-side countdown runs side two after another lead-in, then logs once", () => {
  const first = work(true);
  expect(timerLabel(first, 6_000)).toBe("Set 2, first side");
  const second = stepAt(first, 35_100)!.timer!;
  expect(second).toEqual({ ...first, side: 2, startsAt: 40_000 });
  expect(timerLabel(second, 41_000)).toBe("Set 2, second side");
  expect(stepAt(second, 70_000)).toEqual({ at: 70_000, seconds: 30 });
});

test("stop logs whole seconds; side two then runs as long as side one", () => {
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

test("a check starts rest, unless the exercise has none or no set is open", () => {
  const after = (state: Session) => timerAfterLog(rest(1), state, "row", true, 1_000);
  expect(after(session({ row: [set, null] }))).toEqual(rest(61_000));
  expect(after(session({ row: [set, null] }, 0))).toBeUndefined();
  expect(after(session({ row: [set] }))).toBeUndefined();
  expect(timerAfterLog(rest(1), session({ row: [null, null] }), "row", false, 1_000)).toEqual(rest(1));
});

test("a countdown outlives changes to other sets only", () => {
  const timer = work();
  const after = (plank: Log, exerciseId: string, checked: boolean) =>
    timerAfterLog(timer, session({ plank, row: [set, null] }), exerciseId, checked, 1_000);
  expect(after([null, null], "row", true)).toBe(timer);
  expect(after([set, null], "plank", true)).toBe(timer);
  expect(after([null, set], "plank", true)).toEqual(rest(61_000));
  expect(after([null], "plank", false)).toBeUndefined();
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
  // Side one ends at 35 s, side two at 70 s.
  const minuteLater = openAt(run, 130_000);
  expect(minuteLater.doc).toMatchObject({ updatedAt: 70_000, body: { exercises: [{ log: [null, set] }] } });
  expect(minuteLater).toMatchObject({ timer: undefined, finishedAt: undefined });
  expect(openAt(run, 80_000).timer).toEqual(rest(130_000));

  const hours = 3_600_000;
  expect(openAt(run, 13 * hours).finishedAt).toBe(70_000);
  expect(openAt({ doc, timer: undefined }, 13 * hours).finishedAt).toBeUndefined();
  expect(closesAt({ doc: minuteLater.doc, timer: rest(14 * hours) }, 13 * hours)).toBeUndefined();
});

test("12 hours after the last change a session closes", () => {
  const { doc } = applyStep(
    { doc: { updatedAt: 0, body: session({ plank: [null, null] }) } as SessionDoc, timer: work() },
    { at: 7_000, seconds: 30 },
  );
  const later = 7_000 + 12 * 3_600_000;
  expect(closesAt({ doc, timer: undefined }, later - 1)).toBeUndefined();
  expect(closesAt({ doc, timer: undefined }, later)).toBe(7_000);
});

test("only a check starts rest; uncheck, Add and Remove set keep the timer", () => {
  const doc = { updatedAt: 0, body: session({ row: [set, null] }) } as SessionDoc;
  const after = (log: Log) => logSets({ doc, timer: rest(5) }, "row", log, 1_000).timer;
  expect(after([null, null])).toEqual(rest(5));
  expect(after([set, null, null])).toEqual(rest(5));
  expect(after([set])).toEqual(rest(5));
  expect(logSets({ doc, timer: undefined }, "row", [set, set], 1_000).timer).toBeUndefined();
  const open = { ...doc, body: session({ row: [null, null] }) };
  expect(logSets({ doc: open, timer: rest(5) }, "row", [set, null], 1_000).timer).toEqual(rest(61_000));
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
  expect(loadTimer(undefined)).toBeUndefined();
  expect(loadTimer({ ...open, startedAt: 8 })).toBeUndefined();
  expect(loadTimer(session({ plank: [null, set] }))).toBeUndefined();
  expect(loadTimer(session({ plank: [null] }))).toBeUndefined();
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
