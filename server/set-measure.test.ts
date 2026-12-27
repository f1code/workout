import type { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { enrollmentLink, openDb } from "./auth.ts";
import { createDocs } from "./docs.ts";
import { setMeasure } from "./set-measure.ts";

const { profile, library } = windsurfCamp;
const carry = { ...library.find((e) => e.id === "suitcase-carry")!, measure: "duration", favorite: true };

let db: DatabaseSync;
let user: string;
const push = (id: string, kind: string, body: object, updatedAt = 1, deleted = false) =>
  createDocs(db).push(user, { docs: [{ id, kind, body, updatedAt, deleted }] });
const pushCarry = (over: object, updatedAt = 2, deleted = false) =>
  push("exercise:suitcase-carry", "exercise", { ...carry, ...over }, updatedAt, deleted);
const pull = (cursor = 0) => createDocs(db).pull(user, `/api/docs?cursor=${cursor}`).json as { docs: any[]; cursor: number };

beforeEach(() => {
  db = openDb(":memory:");
  enrollmentLink(db, "https://workout.test", "Mary Ann");
  user = db.prepare("SELECT id FROM users").get()!.id as string;
  push("profile", "profile", profile);
  pushCarry({}, 1);
});

test("changes the measure alone and reaches devices; a second run writes nothing", () => {
  const { cursor } = pull();
  const start = Date.now();
  expect(setMeasure(db, "Mary Ann")).toBe("exercise:suitcase-carry now has weight_duration.");
  const after = pull(cursor);
  expect(after.docs.map(({ body }) => body)).toEqual([{ ...carry, measure: "weight_duration" }]);
  expect(after.docs[0].updatedAt).toBeGreaterThanOrEqual(start);
  expect(setMeasure(db, "Mary Ann")).toBe("exercise:suitcase-carry already has weight_duration.");
  expect(pull(after.cursor).docs).toEqual([]);
});

test("beats an edit stamped by a clock that ran ahead", () => {
  const future = Date.now() + 1e9;
  pushCarry({}, future);
  const { cursor } = pull();
  setMeasure(db, "Mary Ann");
  expect(pull(cursor).docs[0].updatedAt).toBe(future + 1);
});

test.each<[string, () => unknown, string, string]>([
  ["an unknown account", () => {}, "Mary", 'no account "Mary"'],
  ["a deleted exercise", () => pushCarry({}, 2, true), "Mary Ann", "holds no exercise:suitcase-carry"],
  ["a missing exercise", () => db.exec("DELETE FROM docs WHERE kind = 'exercise'"), "Mary Ann", "holds no exercise:suitcase-carry"],
  ["another measure", () => pushCarry({ measure: "reps" }), "Mary Ann", "has measure reps"],
  ["no item with loads", () => pushCarry({ equipment: ["mat"] }), "Mary Ann", "exactly one profile item with loads"],
  ["two items with loads", () => pushCarry({ equipment: ["bands", "single dumbbell"] }), "Mary Ann", "exactly one profile item with loads"],
  ["a body the schema rejects", () => pushCarry({ pattern: "jump" }), "Mary Ann", "pattern"],
])("refuses %s and writes nothing", (_name, change, account, message) => {
  change();
  const before = pull();
  expect(() => setMeasure(db, account)).toThrow(message);
  expect(pull()).toEqual(before);
});
