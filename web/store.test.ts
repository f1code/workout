import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { CycleFile } from "../core/schema.ts";
import { type Change, type Doc, importDocs, openDb, put, readAll, remove } from "./store.ts";

const { profile, library } = CycleFile.parse(windsurfCamp);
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
