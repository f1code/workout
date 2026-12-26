import { IDBFactory } from "fake-indexeddb";
import { describe, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { pick } from "../core/picker.ts";
import type { LoggedSet, Session } from "../core/schema.ts";
import {
  type CycleDoc,
  doseText,
  finish,
  lastMinutes,
  libraryOf,
  liveCycle,
  minutesLeft,
  nextOpen,
  parseMinutes,
  parseSet,
  pickInput,
  positionIn,
  prefill,
  previousLog,
  recordOf,
  type SessionExercise,
  sessionChange,
  setsText,
  setText,
  unfinishedSession,
  withLog,
} from "./session.ts";
import { type Change, Doc, openDb, put, readAll, type StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

const NOW = 1_000_000;

function fixtureDocs(updatedAt = 1): StoredDoc[] {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  return parsed.docs.map((doc) => ({ ...doc, updatedAt, deleted: false, unsent: true }) as StoredDoc);
}

function start(docs: StoredDoc[], removed: string[] = [], minutes = 30) {
  const cycle = liveCycle(docs)!;
  const input = { ...pickInput(docs, cycle, NOW, 7), minutes };
  const picked = pick(input);
  const change = sessionChange({ docs, cycleId: cycle.id, input, picked, removed: new Set(removed), startedAt: NOW + 5 });
  if (change.kind !== "session") throw new Error("no session");
  return { change, picked };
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
  const input = pickInput(docs, cycle, NOW, 7);
  expect(input.cycle.prescriptions).toEqual(prescriptions.slice(2).map(({ body }) => body));
  expect(input).toMatchObject({ history: [], cyclePosition: 0, now: NOW, seed: 7 });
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
  expect(pickInput(all, cycle, NOW, 7)).toMatchObject({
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
  const DAY = 24 * 60 * 60 * 1000;
  const ONLY = "goblet-squat"; // 8–15 reps; single dumbbell, 2–18 kg in steps of 2.
  const docs = fixtureDocs().filter((doc) => doc.kind !== "prescription" || doc.body.exerciseId === ONLY);
  const cycle = liveCycle(docs)!;

  function next(all: StoredDoc[], now: number) {
    const input = { ...pickInput(all, cycle, now, 7), minutes: 15 };
    return sessionChange({ docs: all, cycleId: cycle.id, input, picked: pick(input), removed: new Set(), startedAt: now });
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
  [[set(9, 12.5)], undefined, false, "12.5 × 9", ""],
] as const)("sets text %#", (sets, measure, perSide, values, unit) => {
  expect(setsText([...sets], measure && { measure, perSide })).toEqual({ values, unit });
});
