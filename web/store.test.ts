import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { CycleFile } from "../core/schema.ts";
import { type Change, type Doc, importDocs, mergeDocs, openDb, put, readAll, remove } from "./store.ts";

const { profile, library, cycle } = CycleFile.parse(windsurfCamp);
const change: Change = { id: "profile", kind: "profile", body: profile };
const exercise: Doc = {
  id: `exercise:${library[0]!.id}`,
  kind: "exercise",
  body: library[0]!,
  updatedAt: 5,
  deleted: false,
};

let db: IDBDatabase;
let clock: number;

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  clock = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  db = await openDb();
});

test("put stamps updatedAt and marks the doc unsent", async () => {
  await put(db, change);
  clock = 2000;
  await put(db, { ...change, body: { ...profile, age: 46 } });
  expect(await readAll(db)).toEqual([
    { ...change, body: { ...profile, age: 46 }, updatedAt: 2000, deleted: false, unsent: true },
  ]);
});

test("an edit is later than the doc it replaces, even one from a clock set ahead", async () => {
  await put(db, change, 9000);
  expect((await put(db, change)).updatedAt).toBe(9001);
  await remove(db, "profile");
  expect(await readAll(db)).toMatchObject([{ updatedAt: 9002, deleted: true }]);
});

test("put keeps a given updatedAt", async () => {
  await put(db, change, 5);
  expect(await readAll(db)).toEqual([{ ...change, updatedAt: 5, deleted: false, unsent: true }]);
});

test("remove keeps the doc, stamped and unsent", async () => {
  await put(db, change);
  clock = 2000;
  await remove(db, "profile");
  await remove(db, "exercise:absent");
  expect(await readAll(db)).toEqual([{ ...change, updatedAt: 2000, deleted: true, unsent: true }]);
});

test("import stamps new docs and keeps a backup's updatedAt and deleted", async () => {
  const stored = await importDocs(db, [change]);
  expect(stored).toEqual([{ ...change, updatedAt: 1000, deleted: false, unsent: true }]);
  expect(await readAll(db)).toEqual(stored);

  await remove(db, "profile");
  await importDocs(db, [exercise, { ...change, updatedAt: 7, deleted: true }]);
  expect(await readAll(db)).toEqual([
    { ...exercise, unsent: true },
    { ...change, updatedAt: 7, deleted: true, unsent: true },
  ]);
});

test("import refuses when a live doc exists", async () => {
  await put(db, change);
  await expect(importDocs(db, [exercise])).rejects.toThrow("already holds data");
  expect(await readAll(db)).toHaveLength(1);
});

test("a failed write saves nothing", async () => {
  const uncloneable = { ...exercise, body: () => {} } as unknown as Doc;
  await expect(importDocs(db, [{ ...change, updatedAt: 1, deleted: false }, uncloneable])).rejects.toThrow();
  expect(await readAll(db)).toEqual([]);
});

describe("merge", () => {
  const { prescriptions, ...body } = cycle;
  const cycleDoc = (uuid: string, updatedAt: number): Doc => ({ id: `cycle:${uuid}`, kind: "cycle", body, updatedAt, deleted: false });
  const active = cycleDoc(crypto.randomUUID(), 100);
  const aged = (age: number, updatedAt: number): Doc => ({ ...change, body: { ...profile, age }, updatedAt, deleted: false });
  const marked = (favorite: boolean, updatedAt: number, deleted = false) =>
    ({ ...exercise, body: { ...exercise.body, favorite }, updatedAt, deleted }) as Doc;
  const stored = async (id: string) => (await readAll(db)).find((doc) => doc.id === id);

  beforeEach(() => put(db, active, active.updatedAt));

  test("adds new docs as unsent, with their updatedAt", async () => {
    const merged = await mergeDocs(db, [active, exercise]);
    expect(merged).toMatchObject({ saved: 1 });
    expect(merged!.docs.toSorted((a, b) => (a.id < b.id ? -1 : 1))).toEqual(await readAll(db));
    expect(await stored(exercise.id)).toEqual({ ...exercise, unsent: true });
  });

  test.each([
    ["later", 51, 60],
    ["equal", 50, 45],
    ["older", 49, 45],
  ])("a doc with %s updatedAt", async (_name, updatedAt, age) => {
    await put(db, aged(45, 0), 50);
    await mergeDocs(db, [active, aged(60, updatedAt)]);
    expect((await stored("profile"))!.body).toMatchObject({ age });
  });

  test("the later of a delete and an edit wins", async () => {
    await put(db, marked(true, 0), 50);
    await mergeDocs(db, [active, marked(false, 49, true)]);
    expect(await stored(exercise.id)).toMatchObject({ deleted: false });
    await mergeDocs(db, [active, marked(false, 51, true)]);
    expect(await stored(exercise.id)).toMatchObject({ deleted: true });
    await mergeDocs(db, [active, marked(false, 50)]);
    expect(await stored(exercise.id)).toMatchObject({ deleted: true });
  });

  test("a second import changes nothing", async () => {
    await mergeDocs(db, [active, exercise]);
    const before = await readAll(db);
    expect(await mergeDocs(db, [active, exercise])).toMatchObject({ saved: 0 });
    expect(await readAll(db)).toEqual(before);
  });

  test("the running session stays", async () => {
    const running: Extract<Change, { kind: "session" }> = {
      id: `session:${crypto.randomUUID()}`,
      kind: "session",
      body: {
        startedAt: 1,
        finishedAt: null,
        pick: { state: { cycleId: active.id, cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 },
        exercises: [{ exerciseId: "pull-up", slot: "strength", anchor: true, sets: 1, target: 5, restSec: 90, log: [null] }],
        removed: [],
        trainedMinutes: null,
      },
    };
    const kept = await put(db, running, 50);
    const finished = { ...running, body: { ...running.body, finishedAt: 2, trainedMinutes: 1 }, updatedAt: 60, deleted: false };
    await mergeDocs(db, [active, exercise, finished]);
    expect(await stored(running.id)).toEqual(kept);
    expect(await stored(exercise.id)).toBeDefined();
  });

  test("refuses another active cycle", async () => {
    const other = cycleDoc(crypto.randomUUID(), 200);
    expect(await mergeDocs(db, [other, exercise])).toBeUndefined();
    expect(await mergeDocs(db, [other, active, exercise])).toBeUndefined();
    expect(await readAll(db)).toHaveLength(1);
  });

  test("a failed write saves nothing", async () => {
    const uncloneable = { ...exercise, body: () => {} } as unknown as Doc;
    await expect(mergeDocs(db, [active, aged(60, 1), uncloneable])).rejects.toThrow();
    expect(await readAll(db)).toHaveLength(1);
  });
});
