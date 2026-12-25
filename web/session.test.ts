import { IDBFactory } from "fake-indexeddb";
import { expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { pick } from "../core/picker.ts";
import {
  type CycleDoc,
  doseText,
  lastMinutes,
  liveCycle,
  parseMinutes,
  pickInput,
  sessionChange,
  unfinishedSession,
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
    pickerVersion: 1,
  });
  expect(change.body).toMatchObject({ startedAt: NOW + 5, finishedAt: null, removed: [gone] });
  const rest = new Map(windsurfCamp.cycle.prescriptions.map((p) => [p.exerciseId, p.restSec]));
  expect(change.body.exercises).toEqual(
    all
      .filter(({ exerciseId }) => exerciseId !== gone)
      .map(({ estimatedSeconds, ...exercise }) => ({ ...exercise, restSec: rest.get(exercise.exerciseId) })),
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

test("start reuses the id of a live unfinished session only", () => {
  const docs = fixtureDocs();
  const { change } = start(docs);
  const idAfter = (session: StoredDoc) => start([...docs, session]).change.id;

  expect(idAfter(stored(change))).toBe(change.id);
  expect(idAfter(stored(change, { deleted: true }))).not.toBe(change.id);
  const finished = stored({ ...change, body: { ...change.body, finishedAt: NOW + 9 } });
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
  [3, 8, "weight_reps", true, "3 sets of 8 reps, each side"],
  [1, 1, "reps", false, "1 set of 1 rep"],
  [3, 30, "duration", false, "3 sets of 30 s"],
] as const)("dose: %i × %i %s", (sets, target, measure, perSide, text) => {
  expect(doseText({ sets, target }, { measure, perSide })).toBe(text);
});
