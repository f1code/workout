import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { pick, type PickedExercise, swapCandidates } from "../core/picker.ts";
import type { LoggedSet, Prescription, Session } from "../core/schema.ts";
import {
  addBack,
  anchorRefusal,
  applySwaps,
  type CycleDoc,
  doseText,
  type Draw,
  finish,
  homeStats,
  lastMinutes,
  libraryOf,
  liveCycle,
  localDate,
  minutesLeft,
  nextOpen,
  parseMinutes,
  parseSet,
  pickInput,
  positionIn,
  prefill,
  previousLog,
  rangeText,
  recordOf,
  reshuffle,
  type ReviewFilters,
  reviewGroups,
  reviewRows,
  type SessionExercise,
  sessionChange,
  skip,
  swapIn,
  swapOptions,
  swapStreak,
  setsText,
  setText,
  type Swaps,
  unfinishedSession,
  whyOf,
  withLog,
} from "./session.ts";
import { type Change, Doc, openDb, put, readAll, type StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

const NOW = 1_000_000;
const DAY = 24 * 60 * 60_000;

function fixtureDocs(updatedAt = 1): StoredDoc[] {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  return parsed.docs.map((doc) => ({ ...doc, updatedAt, deleted: false, unsent: true }) as StoredDoc);
}

function start(docs: StoredDoc[], removed: string[] = [], minutes = 30, draw: Draw = { now: NOW, seed: 7 }, swaps: Swaps = new Map()) {
  const cycle = liveCycle(docs)!;
  const input = { ...pickInput(docs, cycle, draw), minutes };
  const picked = pick(input);
  const change = sessionChange({ docs, cycleId: cycle.id, draw, input, picked, swapped: applySwaps(picked.exercises, swaps), removed: new Set(removed), startedAt: NOW + 5 });
  if (change.kind !== "session") throw new Error("no session");
  return { change, picked, input };
}

const stored = (change: Change, over: Partial<StoredDoc> = {}) =>
  ({ ...change, updatedAt: NOW, deleted: false, unsent: true, ...over }) as StoredDoc;

const set = (value: number, weightKg: number | null = null): LoggedSet => ({ value, weightKg });

const row = (exerciseId: string, log: SessionExercise["log"]): SessionExercise => ({
  exerciseId,
  slot: "strength",
  anchor: true,
  sets: 3,
  target: 8,
  restSec: 60,
  log,
});

/** A session finished at `startedAt` + 1. */
function finished(docs: StoredDoc[], startedAt: number, exercises: SessionExercise[]) {
  const { change } = start(docs);
  const body = finish({ ...change.body, startedAt, exercises }, libraryOf(docs), startedAt + 1);
  return stored({ ...change, body });
}

test("pick input takes the newest live cycle and its live prescriptions only", () => {
  const [older, newer, deleted] = [fixtureDocs(1), fixtureDocs(2), fixtureDocs(3)];
  const deletedCycle = deleted.find((doc) => doc.kind === "cycle")!;
  deletedCycle.deleted = true;
  const cycle = newer.find((doc): doc is CycleDoc => doc.kind === "cycle")!;
  const prescriptions = newer.filter((doc) => doc.kind === "prescription");
  prescriptions[0]!.deleted = true;
  const missing = prescriptions[1]!.body.exerciseId;
  const docs = [
    ...older.filter((doc) => doc.kind !== "exercise"),
    ...newer.filter((doc) => doc.id !== `exercise:${missing}`),
    ...deleted.filter((doc) => doc.kind !== "exercise"),
  ];

  expect(liveCycle(docs)).toBe(cycle);
  const input = pickInput(docs, cycle, { now: NOW, seed: 7 });
  expect(input.cycle.prescriptions).toEqual(prescriptions.slice(2).map(({ body }) => body));
  expect(input).toMatchObject({ history: [], cyclePosition: 0, now: NOW, seed: 7 });
});

test("the why comes from the live prescription in the given cycle", () => {
  const docs = fixtureDocs();
  const { id } = liveCycle(docs)!;
  const prescription = docs.find((doc) => doc.kind === "prescription" && doc.body.exerciseId === "pull-up")!;
  const other = { ...prescription, id: "prescription:other:pull-up", body: { ...prescription.body, why: "Other" } } as StoredDoc;
  const all = [other, ...docs];
  expect(whyOf(all, id, "pull-up")).toMatch(/^Lats/);
  expect(whyOf(all, "cycle:other", "pull-up")).toBe("Other");
  expect(whyOf(all, "cycle:other", "plank")).toBeUndefined();
  expect(whyOf([{ ...other, deleted: true }], "cycle:other", "pull-up")).toBeUndefined();
});

test("a session keeps its pick input, the remaining exercises and this proposal's removals", () => {
  const docs = fixtureDocs();
  const all = start(docs).picked.exercises;
  const gone = all[1]!.exerciseId;
  const { change } = start(docs, [gone, "not-proposed"]);

  expect(change.body.pick).toEqual({
    state: { cycleId: liveCycle(docs)!.id, cyclePosition: 0, minutes: 30 },
    now: NOW,
    seed: 7,
    pickerVersion: 2,
  });
  expect(change.body).toMatchObject({ startedAt: NOW + 5, finishedAt: null, removed: [gone] });
  const prescriptions = new Map(windsurfCamp.cycle.prescriptions.map((p) => [p.exerciseId, p]));
  expect(change.body.exercises).toEqual(
    all
      .filter(({ exerciseId }) => exerciseId !== gone)
      .map(({ estimatedSeconds, ...exercise }) => ({
        ...exercise,
        range: prescriptions.get(exercise.exerciseId)!.reps ?? prescriptions.get(exercise.exerciseId)!.seconds,
        restSec: prescriptions.get(exercise.exerciseId)!.restSec,
        log: Array(exercise.sets).fill(null),
      })),
  );
});

test("a session doc passes the schema and survives the store", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openDb();
  const { change } = start(fixtureDocs());
  const saved = await put(db, change);
  expect(await readAll(db)).toEqual([saved]);
  const { unsent, ...doc } = saved;
  expect(Doc.parse(doc)).toEqual(doc);
  expect(Doc.safeParse({ ...doc, id: "session:1" }).success).toBe(false);
});

test("start reuses the id of a live unfinished session without logged sets only", () => {
  const docs = fixtureDocs();
  const { change } = start(docs);
  const idAfter = (session: StoredDoc) => start([...docs, session]).change.id;

  expect(idAfter(stored(change))).toBe(change.id);
  expect(idAfter(stored(change, { deleted: true }))).not.toBe(change.id);
  const { exerciseId } = change.body.exercises[0]!;
  expect(idAfter(stored({ ...change, body: withLog(change.body, exerciseId, [set(8)]) }))).not.toBe(change.id);
  const finished = stored({ ...change, body: finish(change.body, [], NOW + 9) });
  expect(unfinishedSession([finished])).toBeUndefined();
  expect(idAfter(finished)).not.toBe(change.id);
});

describe("home stats", () => {
  afterEach(() => vi.unstubAllEnvs());

  const now = Date.UTC(2027, 2, 1, 12);
  const docs = fixtureDocs();
  const cycle = liveCycle(docs)!;
  const total = cycle.body.totalMinutes;
  type Trained = [daysAgo: number, minutes: number, over?: { cycleId?: string; deleted?: boolean; unfinished?: boolean }];

  const statsOf = (sessions: Trained[], at = now) =>
    homeStats([...docs, ...sessions.map((session, i) => trained(session, i))], cycle, at);

  function trained([daysAgo, minutes, { cycleId = cycle.id, deleted = false, unfinished = false } = {}]: Trained, i: number) {
    const { body } = start(docs).change;
    const startedAt = now - daysAgo * DAY;
    const done = unfinished ? {} : { finishedAt: startedAt + 1, trainedMinutes: minutes };
    const pick = { ...body.pick, state: { ...body.pick.state, cycleId } };
    return stored({ id: `session:${i}`, kind: "session", body: { ...body, pick, startedAt, ...done } }, { deleted });
  }

  /** From the end date: trained minutes of 28 days over the pace. */
  const paceDays = (sessions: Trained[]) => {
    const own = sessions.filter(([, , over]) => !over?.cycleId).reduce((sum, [, minutes]) => sum + minutes, 0);
    const recent = sessions.filter(([daysAgo]) => daysAgo < 28).reduce((sum, [, minutes]) => sum + minutes, 0);
    return (((statsOf(sessions).endsAt! - now) / DAY) * recent) / (total - own);
  };

  test("the week counts finished sessions of every cycle in the last 7 days", () => {
    const sessions: Trained[] = [
      [-0.01, 10],
      [6.99, 20.6],
      [7, 100],
      [1, 5, { cycleId: "cycle:other" }],
      [1, 100, { deleted: true }],
      [1, 100, { unfinished: true }],
    ];
    expect(statsOf(sessions).weekMinutes).toBe(35);
    // Sums to 0.9999999999999999.
    expect(statsOf(Array.from({ length: 10 }, (): Trained => [1, 0.1])).weekMinutes).toBe(1);
  });

  test.each<[string, Trained[], number]>([
    ["at least 7 days", [[2, 45]], 7],
    ["since the first session", [[2, 45], [14, 45]], 14],
    ["at most 28 days", [[2, 45], [20, 45], [40, 45]], 28],
    ["since the return from a break of over 28 days", [[1, 45], [10, 45], [39, 45], [60, 45]], 10],
    ["past a break of 20 days", [[1, 45], [21, 45], [35, 45]], 28],
    ["since the first session of any cycle", [[1, 45], [20, 45, { cycleId: "cycle:other" }]], 20],
  ])("the pace counts %s", (_, sessions, days) => {
    expect(paceDays(sessions)).toBeCloseTo(days, 6);
  });

  test("the end date needs trained minutes in the last 28 days", () => {
    expect(statsOf([])).toEqual({ weekMinutes: 0, complete: false, endsAt: undefined, daysSinceLast: undefined });
    expect(statsOf([[28, 45]])).toMatchObject({ endsAt: undefined, daysSinceLast: 28 });
    expect(statsOf([[1, 0]]).endsAt).toBeUndefined();
    expect(statsOf([[1, 0.5]]).endsAt).toBeGreaterThan(now);
    expect(new Date(statsOf([[1, 1e-9]]).endsAt!).getTime(), "in the range of Date").not.toBeNaN();
  });

  test("the cycle total completes the cycle", () => {
    expect(statsOf([[1, total - 1]])).toMatchObject({ complete: false, endsAt: expect.any(Number) });
    for (const minutes of [total - 1e-10, total, total + 50]) {
      expect(statsOf([[1, minutes]])).toMatchObject({ complete: true, endsAt: undefined });
    }
    expect(statsOf([[1, total, { cycleId: "cycle:other" }]]).complete).toBe(false);
  });

  test("days since the last session follow the device's calendar", () => {
    vi.stubEnv("TZ", "Europe/Paris");
    const days = (from: string, to: string) => {
      const at = new Date(to).getTime();
      return statsOf([[(now - new Date(from).getTime()) / DAY, 45]], at).daysSinceLast;
    };
    expect(days("2027-03-01T00:01", "2027-03-01T23:59")).toBe(0);
    expect(days("2027-03-01T23:59", "2027-03-02T00:01")).toBe(1);
    // 23 and 25 hours long.
    expect(days("2027-03-28T00:30", "2027-03-29T00:10")).toBe(1);
    expect(days("2027-10-31T00:10", "2027-10-31T23:50")).toBe(0);
    expect(days("2027-10-30T12:00", "2027-11-01T12:00")).toBe(2);
    expect(days("2027-03-02T00:01", "2027-03-01T23:59"), "newer than now").toBe(0);
  });
});

test("minutes default to the last session's, else 30", () => {
  const docs = fixtureDocs();
  expect(lastMinutes(docs)).toBe(30);
  const at = (minutes: number, startedAt: number) => {
    const { change } = start(docs, [], minutes);
    return stored({ ...change, body: { ...change.body, startedAt } });
  };
  expect(lastMinutes([...docs, at(50, 2), at(20, 1)])).toBe(50);
});

test.each([
  ["15", 15],
  [" 120 ", 120],
  ["14", undefined],
  ["121", undefined],
  ["30.5", undefined],
  ["1e2", undefined],
  ["0x1E", undefined],
  ["", undefined],
  ["abc", undefined],
])("minutes %j give %s", (text, minutes) => {
  expect(parseMinutes(text)).toBe(minutes);
});

test.each([
  [3, 8, 12.5, "weight_reps", true, "3 sets of 8 reps at 12.5 kg, each side"],
  [3, 8, null, "weight_reps", true, "3 sets of 8 reps, each side"],
  [1, 1, undefined, "reps", false, "1 set of 1 rep"],
  [3, 30, null, "duration", false, "3 sets of 30 s"],
  [3, 30, 20, "weight_duration", true, "3 sets of 30 s at 20 kg, each side"],
  [3, 30, null, "weight_duration", true, "3 sets of 30 s, each side"],
] as const)("dose: %i × %i at %s, %s", (sets, target, weightKg, measure, perSide, text) => {
  expect(doseText({ sets, target, weightKg }, { measure, perSide })).toBe(text);
});

test("finished sessions give history and position; other cycles count for history only", () => {
  const docs = fixtureDocs();
  const cycle = liveCycle(docs)!;
  const mine = finished(docs, 1, [row("pull-up", [set(5), null, set(7)]), row("single-leg-rdl", [null])]);
  const other = finished(docs, 2, [row("pull-up", [set(6)]), row("gone", [null])]);
  if (mine.kind !== "session" || other.kind !== "session") throw new Error("no session");
  other.body.pick.state.cycleId = "cycle:other";
  const unfinished = start(docs).change;
  unfinished.body.exercises = [row("pull-up", [set(9)])];
  const all = [...docs, mine, other, stored(unfinished)];

  // 2 sets × (6 reps × 3 s + 60 s rest) + 45 s
  expect(mine.body.trainedMinutes).toBeCloseTo(201 / 60);
  expect(positionIn(all, cycle.id)).toBe(mine.body.trainedMinutes);
  expect(pickInput(all, cycle, { now: NOW, seed: 7 })).toMatchObject({
    cyclePosition: mine.body.trainedMinutes,
    history: [
      { startedAt: 2, exercises: [{ exerciseId: "pull-up", slot: "strength", sets: [set(6)] }] },
      {
        startedAt: 1,
        exercises: [
          { exerciseId: "pull-up", slot: "strength", sets: [set(5), set(7)] },
          { exerciseId: "single-leg-rdl", slot: "strength", sets: [] },
        ],
      },
    ],
  });
});

test("previous sets come from the latest finished session that logged the exercise", () => {
  const docs = fixtureDocs();
  const log = [set(5), null];
  const all = [...docs, finished(docs, 1, [row("pull-up", [set(1)])]), finished(docs, 2, [row("pull-up", log)])];
  expect(previousLog([...all, finished(docs, 3, [row("pull-up", [null])])], "pull-up")).toEqual(log);
  expect(previousLog(all, "single-leg-rdl")).toEqual([]);
});

test("weight prefill: highest-numbered set of this session, else the target load, else blank", () => {
  const log = [null, null, null];
  expect(prefill({ log: [set(6, 20), set(6, 22.5), null], target: 8, weightKg: 12 })).toEqual({ weight: "22.5", value: "8" });
  expect(prefill({ log, target: 8, weightKg: 12 })).toEqual({ weight: "12", value: "8" });
  expect(prefill({ log, target: 8, weightKg: null })).toEqual({ weight: "", value: "8" });
  expect(prefill({ log, target: 8 })).toEqual({ weight: "", value: "8" });
});

describe("the next session's target", () => {
  const ONLY = "goblet-squat"; // 8–15 reps; single dumbbell, 2–18 kg in steps of 2.
  const docs = fixtureDocs().filter((doc) => doc.kind !== "prescription" || doc.body.exerciseId === ONLY);
  const cycle = liveCycle(docs)!;

  function next(all: StoredDoc[], now: number) {
    const { change } = start(all, [], 15, { now, seed: 7 });
    return { ...change, body: { ...change.body, startedAt: now } };
  }

  /** The row after one finished session per entry; an entry is `[day, ...sets]`. */
  function after(...sessions: [day: number, ...sets: LoggedSet[]][]) {
    let all = docs;
    for (const [day, ...sets] of sessions) {
      const change = next(all, day * DAY);
      const body = finish(withLog(change.body, ONLY, sets), libraryOf(all), day * DAY + 1);
      all = [...all, stored({ ...change, body })];
    }
    const last = sessions.at(-1)![0];
    return (gap: number, change = (docs: StoredDoc[]) => docs) =>
      next(change(all), (last + gap) * DAY).body.exercises[0]!;
  }
  const three = (value: number, weightKg: number) => [set(value, weightKg), set(value, weightKg), set(value, weightKg)];

  test("R1: the top of the range raises the load, and the first set prefills it", () => {
    const row = after([1, ...three(15, 10)])(2);
    expect(row).toMatchObject({ target: 8, weightKg: 12, range: [8, 15], suggestHarder: false });
    expect(prefill(row)).toEqual({ weight: "12", value: "8" });
  });

  test("R5: logged values move it, not the earlier target", () => {
    expect(after([1, ...three(8, 10)])(2)).toMatchObject({ target: 9, weightKg: 10 });
    expect(after([1, ...three(8, 10)], [3, ...three(12, 14)])(2)).toMatchObject({ target: 13, weightKg: 14 });
  });

  test("R6: at the heaviest load reps pass the range", () => {
    expect(after([1, ...three(15, 18)])(2)).toMatchObject({ target: 16, weightKg: 18 });
    expect(after([1, ...three(19, 18)])(2)).toMatchObject({ target: 20, weightKg: 18 });
  });

  test("R7: two misses in a row lower the load", () => {
    expect(after([1, ...three(5, 10)])(2)).toMatchObject({ target: 8, weightKg: 10 });
    expect(after([1, ...three(5, 10)], [3, ...three(6, 10)])(2)).toMatchObject({ target: 8, weightKg: 8 });
  });

  test("R8: 14 days without a session take 10% off the reps", () => {
    const row = after([1, ...three(12, 10)]);
    expect(row(13)).toMatchObject({ target: 13, weightKg: 10 });
    expect(row(14)).toMatchObject({ target: 10, weightKg: 10 });
  });

  test("the range it was logged under counts: a new range starts at its bottom", () => {
    const row = after([1, ...three(12, 10)])(2, (docs) =>
      docs.map((doc) => (doc.kind === "prescription" ? { ...doc, body: { ...doc.body, reps: [6, 20] } } : doc)),
    );
    expect(row).toMatchObject({ target: 6, weightKg: 10, range: [6, 20] });
  });

  test("without a live profile the load stays as logged", () => {
    const row = after([1, ...three(15, 10)])(2, (docs) =>
      docs.map((doc) => (doc.kind === "profile" ? { ...doc, deleted: true } : doc)),
    );
    expect(row).toMatchObject({ target: 15, weightKg: 10 });
  });
});

test.each([
  ["22,5", "8", { weightKg: 22.5, value: 8 }],
  [" 10. ", " 8 ", { weightKg: 10, value: 8 }],
  [".5", "1200", { weightKg: 0.5, value: 1200 }],
  ["0", "0", {}],
  ["", "", {}],
  ["-1", "8.5", {}],
  ["1e2", "1e2", {}],
  ["1,000.5", "0x8", {}],
  ["9".repeat(400), "9".repeat(400), {}],
])("weight %j and reps %j give %j", (weight, value, parsed) => {
  expect(parseSet({ weight, value }, "weight_reps")).toEqual({ weightKg: undefined, value: undefined, ...parsed });
});

test("measures without weight ignore the weight text", () => {
  expect(parseSet({ weight: "", value: "30" }, "duration")).toEqual({ weightKg: null, value: 30 });
});

test("weight_duration reads both", () => {
  expect(parseSet({ weight: "12,5", value: "30" }, "weight_duration")).toEqual({ weightKg: 12.5, value: 30 });
  expect(parseSet({ weight: "", value: "30" }, "weight_duration")).toEqual({ weightKg: undefined, value: 30 });
});

test("next exercise: first open one below, else first open one above", () => {
  const [open, full] = [[set(1), null], [set(1)]];
  expect(nextOpen([row("a", open), row("b", full), row("c", full), row("d", open)], "b")).toBe("d");
  expect(nextOpen([row("a", open), row("b", open), row("c", full)], "c")).toBe("a");
  expect(nextOpen([row("a", full), row("b", full)], "b")).toBeUndefined();
});

test.each([
  [set(8, 10), "weight_reps", "10 × 8"],
  [set(8), "reps", "8"],
  [set(30), "duration", "30 s"],
  [set(30, 20), "weight_duration", "20 kg × 30 s"],
  [set(30), "weight_duration", "30 s"],
] as const)("last value %j as %s", (logged, measure, text) => {
  expect(setText(logged, measure)).toBe(text);
});

test("trained minutes are null exactly while the session is unfinished", () => {
  const { change } = start(fixtureDocs());
  const valid = (over: Partial<Session>) =>
    Doc.safeParse({ ...change, updatedAt: 1, deleted: false, body: { ...change.body, ...over } }).success;
  expect(valid({ finishedAt: 9, trainedMinutes: 0 })).toBe(true);
  expect(valid({ finishedAt: 9 })).toBe(false);
  expect(valid({ trainedMinutes: 3 })).toBe(false);
});

test("minutes left count open sets, and setup until the first logged set", () => {
  const docs = fixtureDocs();
  const left = (...exercises: SessionExercise[]) =>
    minutesLeft({ ...start(docs).change.body, exercises }, libraryOf(docs));
  // Pull-up set: 8 reps × 3 s + 60 s rest. Setup: 45 s.
  const open = [null, null, null, null, null];
  expect(left(row("pull-up", open))).toBe(Math.round((5 * 84 + 45) / 60));
  expect(left(row("pull-up", [set(3), ...open]))).toBe((5 * 84) / 60);
  expect(left({ ...row("pull-up", [set(8), null]), restSec: 0 })).toBe(1);
  expect(left(row("pull-up", [set(8)]))).toBeUndefined();
});

test("a record spans cycles, newest first, without deleted, running and unlogged sessions", () => {
  const docs = fixtureDocs();
  const at = (startedAt: number, log: SessionExercise["log"]) => finished(docs, startedAt, [row("pull-up", log)]);
  const otherCycle = at(100, [set(5), null, set(4)]);
  if (otherCycle.kind === "session") otherCycle.body.pick.state.cycleId = "cycle:old";
  const running = at(500, [set(50)]);
  if (running.kind === "session") Object.assign(running.body, { finishedAt: null, trainedMinutes: null });
  const all = [...docs, otherCycle, at(200, [set(6)]), at(300, [null]), { ...at(400, [set(60)]), deleted: true }, running];

  const { exposures, best } = recordOf(all as StoredDoc[], "pull-up");
  expect(exposures.map(({ startedAt, sets }) => [startedAt, sets])).toEqual([
    [200, [set(6)]],
    [100, [set(5), set(4)]],
  ]);
  expect(best).toEqual({ startedAt: 200, set: set(6) });
  expect(recordOf(all as StoredDoc[], "plank")).toEqual({ exposures: [], best: undefined });
});

test.each([
  ["weight beats reps", [[set(20, 10)], [set(5, 12.5)]], 2, set(5, 12.5)],
  ["reps decide at equal weight", [[set(8, 10), set(9, 10)], [set(7, 10)]], 1, set(9, 10)],
  ["no weight counts as 0", [[set(1, 2)], [set(30)]], 1, set(1, 2)],
  ["the first session wins a tie", [[set(8)], [set(8)]], 1, set(8)],
])("best set: %s", (_, logs, startedAt, best) => {
  const docs = fixtureDocs();
  const sessions = logs.map((log, i) => finished(docs, i + 1, [row("pull-up", log)]));
  expect(recordOf([...docs, ...sessions], "pull-up").best).toEqual({ startedAt, set: best });
});

test.each([
  [[set(9, 12.5), set(8, 12.5)], "weight_reps", false, "12.5 × 9, 12.5 × 8", "kg × reps"],
  [[set(8), set(1)], "reps", true, "8, 1", "reps, each side"],
  [[set(1)], "reps", false, "1", "rep"],
  [[set(30), set(30)], "duration", true, "30 s, 30 s", "each side"],
  [[set(30)], "duration", false, "30 s", ""],
  [[set(40, 20), set(30)], "weight_duration", true, "20 kg × 40 s, 30 s", "each side"],
  [[set(9, 12.5)], undefined, false, "12.5 × 9", ""],
] as const)("sets text %#", (sets, measure, perSide, values, unit) => {
  expect(setsText([...sets], measure && { measure, perSide })).toEqual({ values, unit });
});

describe("swaps", () => {
  const picked = (exerciseId: string) => ({ exerciseId }) as PickedExercise;
  const swaps = (...pairs: [from: string, to: string][]): Swaps => new Map(pairs.map(([from, to]) => [from, picked(to)]));
  const apply = (proposal: string[], map: Swaps) => {
    const { rows, applied } = applySwaps(proposal.map(picked), map);
    return { ids: rows.map((row) => `${row.proposedId}>${row.exerciseId}`), applied };
  };

  test("a chain keeps the row and records each step in order", () => {
    expect(apply(["x", "a"], swaps(["a", "b"], ["b", "c"]))).toEqual({
      ids: ["x>x", "a>c"],
      applied: [{ from: "a", to: "b" }, { from: "b", to: "c" }],
    });
  });

  test("a swap to an exercise the session already holds does not apply", () => {
    expect(apply(["a", "b"], swaps(["a", "b"]))).toEqual({ ids: ["a>a", "b>b"], applied: [] });
    expect(apply(["a", "x"], swaps(["a", "b"], ["x", "b"]))).toEqual({ ids: ["a>b", "x>x"], applied: [{ from: "a", to: "b" }] });
    expect(apply(["a", "c"], swaps(["a", "b"], ["b", "c"]))).toEqual({ ids: ["a>b", "c>c"], applied: [{ from: "a", to: "b" }] });
  });
});

describe("a reshuffled and swapped session", () => {
  const docs = fixtureDocs();
  const first = start(docs);
  const [gone, swappedOut] = first.picked.exercises.filter(({ slot }) => slot !== "warmup").map((e) => e.exerciseId) as [string, string];
  const draw = reshuffle({ now: NOW, seed: 7 }, 8, first.picked.exercises, new Set([gone]), new Map([[swappedOut, first.picked.exercises[0]!]]));

  const second = start(docs, [], 30, draw);
  const { exercises } = second.picked;
  const from = exercises.findLast(({ slot }) => slot !== "cooldown")!.exerciseId;
  const [to] = swapCandidates(second.input, exercises, from, []) as [PickedExercise];
  const removed = exercises[0]!.exerciseId;
  const { change } = start(docs, [removed], 30, draw, new Map([[from, to]]));
  const { body } = change;

  const ids = ({ exercises }: Session) => exercises.map((e) => e.exerciseId);
  function replay({ pick: { state, pickerVersion, ...draw }, swaps = [], removed }: Session) {
    const input = { ...pickInput(docs, liveCycle(docs)!, draw), cyclePosition: state.cyclePosition, minutes: state.minutes };
    const replayed = pick(input);
    expect(replayed.pickerVersion).toBe(pickerVersion);
    const map: Swaps = new Map(swaps.map(({ from, to }) => [from, { exerciseId: to } as PickedExercise]));
    return applySwaps(replayed.exercises, map).rows.map((row) => row.exerciseId).filter((id) => !removed.includes(id));
  }

  test("keeps refused exercises out, of the proposal and of the candidates", () => {
    expect(draw.leftOut).toEqual([gone, swappedOut]);
    const ids = exercises.map((e) => e.exerciseId);
    for (const id of draw.leftOut!) expect(ids).not.toContain(id);
    for (const { exerciseId } of exercises) {
      for (const c of swapCandidates(second.input, exercises, exerciseId, [])) expect(draw.leftOut).not.toContain(c.exerciseId);
    }
  });

  test("does not suggest a refused exercise as the harder variant", () => {
    const pair = fixtureDocs().filter(
      (doc) => doc.kind !== "prescription" || ["scapular-pull-up", "pull-up"].includes(doc.body.exerciseId),
    );
    const top = windsurfCamp.cycle.prescriptions.find((p) => p.exerciseId === "scapular-pull-up")!.reps![1]!;
    const sets = [set(top), set(top), set(top)];
    const all = [...pair, finished(pair, NOW, [{ ...row("scapular-pull-up", sets), slot: "warmup" }])];
    const suggested = (docs: StoredDoc[], leftOut: string[]) =>
      start(docs, [], 30, { now: NOW + 3e8, seed: 7, leftOut }).picked.exercises.find((e) => e.exerciseId === "scapular-pull-up")!
        .suggestHarder;
    expect(suggested(all, ["pull-up"])).toBe(false);
    const unprescribed = all.filter((doc) => doc.kind !== "prescription" || doc.body.exerciseId !== "pull-up");
    expect(suggested(unprescribed, [])).toBe(true);
  });

  test("replays from the stored doc", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const { unsent, ...doc } = await put(await openDb(), change);
    expect(Doc.parse(doc)).toEqual(doc);
    expect(body).toMatchObject({ swaps: [{ from, to: to.exerciseId }], removed: [removed] });
    expect(replay(body)).toEqual(ids(body));
  });

  test("replays after swaps mid-session, and after swapping back", () => {
    const all = [...docs, stored(change)];
    let session = body;
    for (const { exerciseId } of body.exercises) {
      const [to] = swapOptions(all, session, exerciseId).candidates;
      if (to) session = swapIn(session, exerciseId, to);
    }
    expect(session.swaps!.length).toBeGreaterThan(2);
    expect(replay(session)).toEqual(ids(session));
    for (const { exerciseId } of session.exercises) {
      const { back } = swapOptions(all, session, exerciseId);
      if (back) session = swapIn(session, exerciseId, back);
    }
    expect(replay(session)).toEqual(ids(session));
    expect(swapOptions(all, body, to.exerciseId).back!.exerciseId, "a swap from setup can go back too").toBe(from);
  });

  test("a later reshuffle adds to what the first left out and showed", () => {
    const next = reshuffle(draw, 9, exercises, new Set([removed]), new Map());
    expect(next.leftOut).toEqual([gone, swappedOut, removed]);
    expect(next.shown).toHaveLength(2);
    expect(next.shown![0]).toEqual(draw.shown![0]);
  });

  test("the next proposal does not see the swap", () => {
    const logged = { ...body, exercises: body.exercises.map((e) => ({ ...e, log: e.log.map(() => set(e.target)) })) };
    const done = (over: Partial<Session>) =>
      stored({ ...change, body: finish({ ...logged, ...over }, libraryOf(docs), NOW + 9) });
    const next = (session: StoredDoc) => start([...docs, session], [], 30, { now: NOW + 1e8, seed: 5 }).picked;
    const { shown, leftOut, ...pickOnly } = body.pick;
    expect(next(done({}))).toEqual(next(done({ swaps: undefined, removed: [], pick: pickOnly })));
  });
});

test("a swap streak counts back to the last session that kept or removed the exercise", () => {
  const docs = fixtureDocs();
  const swappedOut = { swaps: [{ from: "pull-up", to: "plank" }] };
  const kept = { exercises: [row("pull-up", [set(5)])] };
  const streak = (...newestFirst: Partial<Session>[]) =>
    swapStreak(
      newestFirst.map((over, i) => {
        const doc = finished(docs, NOW - i * DAY, [row("plank", [set(30)])]);
        return { ...doc, id: `session:${i}`, body: { ...doc.body, ...over } } as StoredDoc;
      }),
      "pull-up",
    );
  expect(streak()).toBe(0);
  expect(streak(swappedOut, {}, swappedOut, kept, swappedOut), "a session without it does not count").toBe(2);
  expect(streak(swappedOut, { removed: ["pull-up"] }, swappedOut)).toBe(1);
  const swappedIn = { ...kept, swaps: [{ from: "plank", to: "pull-up" }] };
  expect(streak(swappedOut, swappedIn, swappedOut), "swapped in, not proposed").toBe(2);
  expect(streak({ ...swappedOut, finishedAt: null }, swappedOut), "running").toBe(1);
});

test("the local date follows the device's calendar", () => {
  expect(localDate(new Date(2026, 0, 5, 0, 1).getTime())).toBe("2026-01-05");
  expect(localDate(new Date(2026, 11, 26, 23, 59).getTime())).toBe("2026-12-26");
});

describe("swap and skip mid-session", () => {
  const docs = fixtureDocs();
  const { change, input } = start(docs);
  const { body } = change;
  const OLD = body.exercises.find((e) => swapOptions(docs, body, e.exerciseId).candidates.length)!.exerciseId;
  const [to] = swapOptions(docs, body, OLD).candidates as [SessionExercise];
  const swapped = swapIn(body, OLD, to);

  test("a swap takes the row's place with its own dose, and is recorded", () => {
    const at = body.exercises.findIndex((e) => e.exerciseId === OLD);
    expect(swapped).toEqual({ ...body, exercises: body.exercises.with(at, to), swaps: [{ from: OLD, to: to.exerciseId }] });
    const prescription = input.cycle.prescriptions.find((p) => p.exerciseId === to.exerciseId)!;
    expect(to).toMatchObject({ restSec: prescription.restSec, range: prescription.reps ?? prescription.seconds });
    expect(to.log).toEqual(Array(to.sets).fill(null));
    const doc = { ...change, body: swapped, updatedAt: 1, deleted: false };
    expect(Doc.parse(doc)).toEqual(doc);
  });

  test("swapping back drops the record, one step at a time", () => {
    const { candidates, back } = swapOptions(docs, swapped, to.exerciseId);
    expect(back!.exerciseId).toBe(OLD);
    expect(candidates.map((c) => c.exerciseId)).not.toContain(OLD);
    expect(swapIn(swapped, to.exerciseId, back!)).not.toHaveProperty("swaps");
    const twice = swapIn(swapped, to.exerciseId, candidates[0]!);
    const third = candidates[0]!.exerciseId;
    const { back: second } = swapOptions(docs, twice, third);
    expect(swapIn(twice, third, second!).swaps).toEqual(swapped.swaps);
  });

  test("exercises removed, swapped out or skipped are no candidates", () => {
    const offered = (session: Session) => swapOptions(docs, session, OLD).candidates.map((c) => c.exerciseId);
    const [first] = offered(body) as [string];
    expect(offered({ ...body, removed: [first] })).not.toContain(first);
    expect(offered({ ...body, swaps: [{ from: first, to: "x" }] })).not.toContain(first);
    const held = { ...row(first, [null]), skipped: true as const };
    expect(offered({ ...body, exercises: [...body.exercises, held] })).not.toContain(first);
  });

  test("the candidate's sets fit the minutes less open and logged sets; a skip frees its time", () => {
    const short = { ...body, pick: { ...body.pick, state: { ...body.pick.state, minutes: 15 } } };
    const others = body.exercises.filter((e) => e.exerciseId !== OLD);
    const setsAfter = (change: (session: Session, row: SessionExercise) => Session) =>
      swapOptions(docs, others.reduce(change, short), OLD).candidates.reduce((sum, c) => sum + c.sets, 0);
    const free = setsAfter((session, e) => skip(session, e.exerciseId));
    expect(setsAfter((session) => session)).toBeLessThan(free);
    expect(setsAfter((session, e) => withLog(session, e.exerciseId, e.log.map(() => set(e.target))))).toBeLessThan(free);
  });

  test("without the session's cycle nothing can be swapped", () => {
    const gone = docs.filter((doc) => doc.kind !== "cycle");
    expect(swapOptions(gone, swapped, to.exerciseId)).toEqual({ candidates: [] });
  });

  test("a skip leaves the open counts and the next card; add back undoes it", () => {
    const session = { ...body, exercises: [row("pull-up", [set(8), null]), row("plank", [null]), row("single-leg-rdl", [null])] };
    const skipped = skip(session, "plank");
    expect(nextOpen(skipped.exercises, "pull-up")).toBe("single-leg-rdl");
    expect(minutesLeft(skipped, libraryOf(docs))).toBeLessThan(minutesLeft(session, libraryOf(docs))!);
    expect(addBack(skipped, "plank")).toEqual(session);
    const none = session.exercises.reduce((s, e) => skip(s, e.exerciseId), session);
    expect(minutesLeft(none, libraryOf(docs))).toBeUndefined();
  });

  test("a skipped exercise earns minutes for its logged sets only", () => {
    const minutes = (...exercises: SessionExercise[]) =>
      finish({ ...body, exercises }, libraryOf(docs), NOW + 9).trainedMinutes;
    const logged = row("pull-up", [set(6), null]);
    expect(minutes({ ...logged, skipped: true })).toBe(minutes(logged));
    expect(minutes({ ...row("pull-up", [null, null]), skipped: true })).toBe(0);
  });
});

describe("cycle review", () => {
  const ALL: ReviewFilters = { show: "cycle", focus: "all", anchors: false, favorites: false, banned: false };
  /** The camp, with changed prescriptions and exercises by id. */
  function camp(prescriptions: Record<string, Partial<Prescription>> = {}, exercises: Record<string, object> = {}) {
    return fixtureDocs().map((doc) => {
      if (doc.kind === "prescription") return { ...doc, body: { ...doc.body, ...prescriptions[doc.body.exerciseId] } };
      if (doc.kind === "exercise") return { ...doc, body: { ...doc.body, ...exercises[doc.body.id] } };
      return doc;
    });
  }
  const rowsOf = (docs: StoredDoc[]) => reviewRows(docs, liveCycle(docs)!.id);
  const outside = (docs: StoredDoc[]) => {
    const plank = docs.find(({ id }) => id === "exercise:plank") as Extract<StoredDoc, { kind: "exercise" }>;
    const add = (id: string, name: string, deleted = false) =>
      ({ ...plank, id: `exercise:${id}`, body: { ...plank.body, id, name, favorite: false, ban: null }, deleted }) as StoredDoc;
    return [...docs, add("side-plank", "Side plank"), add("bird-dog", "Bird dog"), add("old", "Old", true)];
  };
  const ids = (docs: StoredDoc[], filters: Partial<ReviewFilters>) =>
    reviewGroups(rowsOf(docs), { ...ALL, ...filters }).flatMap(({ rows }) => rows.map(({ exercise }) => exercise.id));

  test("groups follow the slots, rows the name; exercises outside the cycle come last", () => {
    const docs = outside(fixtureDocs());
    const groups = reviewGroups(rowsOf(docs), { ...ALL, show: "library" });
    expect(groups.map(({ title }) => title)).toEqual([
      "Warmup", "Power", "Strength", "Accessory", "Core", "Conditioning", "Cooldown", "Not in this cycle",
    ]);
    expect(groups[1]!.rows.map(({ exercise }) => exercise.name)).toEqual(
      groups[1]!.rows.map(({ exercise }) => exercise.name).toSorted(),
    );
    expect(groups.at(-1)!.rows.map(({ exercise }) => exercise.id)).toEqual(["bird-dog", "side-plank"]);
    expect(ids(docs, {})).toHaveLength(30);
  });

  test("filters combine; focus and anchors hide what is outside the cycle", () => {
    const docs = outside(camp({ "easy-elliptical": { anchor: true } }, {
      "pull-up": { favorite: true },
      plank: { favorite: true, ban: { reason: null, date: "2026-12-28" } },
    }));
    expect(ids(docs, { show: "base" })).not.toContain("hollow-hold");
    expect(ids(docs, { show: "build" })).toContain("hollow-hold");
    expect(ids(docs, { show: "library", focus: "health" })).not.toContain("side-plank");
    expect(ids(docs, { show: "library", anchors: true }), "a warmup is none").toHaveLength(5);
    expect(ids(docs, { anchors: true, focus: "health" })).toEqual(["goblet-squat", "push-up"]);
    expect(ids(docs, { show: "library", favorites: true })).toEqual(["pull-up", "plank"]);
    expect(ids(docs, { favorites: true, banned: true })).toEqual(["plank"]);
    expect(reviewGroups(rowsOf(docs), { ...ALL, anchors: true, banned: true })).toEqual([]);
  });

  const refusal = (docs: StoredDoc[], id: string) => {
    const rows = rowsOf(docs);
    return anchorRefusal(rows, rows.find(({ exercise }) => exercise.id === id)!.prescription!);
  };
  const on = { anchor: true };
  const off = { anchor: false };

  test("a seventh anchor is refused, naming only the phases at fault", () => {
    expect(refusal(camp(), "plank")).toBeUndefined();
    const six = camp({ "hollow-hold": on });
    expect(refusal(six, "plank")).toBe("Not changed. At most 6 anchors per phase. Too many in: Build, Peak.");
    expect(refusal(six, "one-arm-row")).toBe("Not changed. At most 6 anchors per phase. Too many in: Build.");
    expect(refusal(camp({ plank: { ...on, phases: ["base"] } }), "hollow-hold"), "in other phases").toBeUndefined();
  });

  test("the fourth anchor and the last health anchor stay", () => {
    expect(refusal(camp(), "pull-up")).toBeUndefined();
    const four = camp({ "pull-up": off });
    expect(refusal(four, "pallof-press")).toBe(
      "Not changed. At least 4 anchors per phase. Too few in: Base, Build, Peak.",
    );
    const oneHealth = camp({ "goblet-squat": off, "dumbbell-swing": on });
    expect(refusal(oneHealth, "push-up")).toBe(
      "Not changed. Each phase needs a health anchor. None left in: Base, Build, Peak.",
    );
    expect(refusal(oneHealth, "pull-up"), "a goal anchor").toBeUndefined();
    expect(refusal(camp({ "goblet-squat": off, "hollow-hold": on }), "push-up"), "both rules").toBe(
      "Not changed. At least 4 anchors per phase. Too few in: Base. " +
        "Each phase needs a health anchor. None left in: Base, Build, Peak.",
    );
  });

  test("a step toward the limits passes", () => {
    const two = camp({ "pull-up": off, "pallof-press": off, "push-up": off });
    expect(refusal(two, "plank"), "2 to 3").toBeUndefined();
    const eight = camp({ plank: on, "dumbbell-swing": on, "face-pull": on });
    expect(refusal(eight, "plank"), "8 to 7").toBeUndefined();
  });

  test("only main exercises in the library count as anchors, banned ones too", () => {
    const warmup = camp({ "hollow-hold": on, "easy-elliptical": on });
    expect(refusal(warmup, "one-arm-row")).toContain("Too many in: Build.");
    expect(refusal(camp({ "easy-elliptical": on }), "plank")).toBeUndefined();
    const missing = camp({ plank: on }).filter(({ id }) => id !== "exercise:plank");
    expect(refusal(missing, "dumbbell-swing")).toBeUndefined();
    const banned = camp({ plank: on }, { plank: { ban: { reason: null, date: "2026-12-28" } } });
    expect(refusal(banned, "dumbbell-swing")).toContain("Too many");
  });

  test.each([
    ["pull-up", "3 sets of 3–8 reps, 120 s rest"],
    ["pallof-press", "3 sets of 8–12 reps, each side, 45 s rest"],
    ["easy-elliptical", "1 set of 90–120 s"],
  ])("the dose of %s", (id, text) => {
    const { exercise, prescription } = rowsOf(fixtureDocs()).find(({ exercise }) => exercise.id === id)!;
    expect(rangeText(prescription!, exercise)).toBe(text);
  });

  test("a range with equal ends shows one number", () => {
    const { exercise, prescription } = rowsOf(camp({ "pull-up": { reps: [1, 1] } })).find((r) => r.exercise.id === "pull-up")!;
    expect(rangeText(prescription!, exercise)).toBe("3 sets of 1 rep, 120 s rest");
  });
});
