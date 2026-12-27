import type { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { enrollmentLink, openDb } from "./auth.ts";
import { createDocs } from "./docs.ts";
import { pushWhy } from "./push-why.ts";

const [{ why: _, ...pullUp }, { why: __, ...rdl }] = windsurfCamp.cycle.prescriptions as [any, any];
const FUTURE = Date.now() + 1e9;

let db: DatabaseSync;
let user: string;
const doc = (body: { exerciseId: string }, updatedAt: number, deleted = false) => ({
  id: `prescription:a:${body.exerciseId}`, kind: "prescription", body, updatedAt, deleted,
});
const pull = (cursor = 0) => createDocs(db).pull(user, `/api/docs?cursor=${cursor}`).json as { docs: any[]; cursor: number };
const text = (exerciseId: string, why = "Lats.") => ({ exerciseId, why });
const file = (...whys: object[]) => ({ cycleId: "cycle:a", whys });

beforeEach(() => {
  db = openDb(":memory:");
  enrollmentLink(db, "https://workout.test", "Mary Ann");
  user = db.prepare("SELECT id FROM users").get()!.id as string;
  createDocs(db).push(user, { docs: [doc(pullUp, 1), doc(rdl, FUTURE), doc({ ...pullUp, exerciseId: "gone" }, 1, true)] });
});

test("adds the texts, changes no other field and reaches devices, also past a clock that ran ahead", () => {
  const { cursor } = pull();
  expect(pushWhy(db, "Mary Ann", file(text("pull-up"), text("single-leg-rdl", "Glutes.")))).toBe("2 texts written, 0 already there.");
  const { docs } = pull(cursor);
  expect(docs.map(({ body }) => body)).toEqual([{ ...pullUp, why: "Lats." }, { ...rdl, why: "Glutes." }]);
  expect(docs[0].updatedAt).toBeGreaterThan(1);
  expect(docs[1].updatedAt).toBe(FUTURE + 1);
});

test("a second push corrects a text and skips an equal one", () => {
  pushWhy(db, "Mary Ann", file(text("pull-up"), text("single-leg-rdl")));
  const { cursor } = pull();
  expect(pushWhy(db, "Mary Ann", file(text("pull-up", "Grip."), text("single-leg-rdl")))).toBe("1 texts written, 1 already there.");
  expect(pull(cursor).docs.map(({ body }) => body.why)).toEqual(["Grip."]);
});

test.each<[string, string, object, string]>([
  ["unknown account", "Mary", file(text("pull-up")), 'no account "Mary"'],
  ["unknown prescription", "Mary Ann", file(text("pull-up"), text("plank")), "holds no prescription:a:plank"],
  ["deleted prescription", "Mary Ann", file(text("pull-up"), text("gone")), "holds no prescription:a:gone"],
  ["another cycle", "Mary Ann", { ...file(text("pull-up")), cycleId: "cycle:b" }, "holds no prescription:b:pull-up"],
  ["blank text", "Mary Ann", file(text("pull-up"), text("single-leg-rdl", " ")), "why"],
  ["long text", "Mary Ann", file(text("pull-up"), text("single-leg-rdl", "x".repeat(201))), "why"],
  ["one id twice", "Mary Ann", file(text("pull-up"), text("pull-up", "Grip.")), "duplicate text for"],
])("%s writes nothing", (_name, account, input, message) => {
  const before = pull();
  expect(() => pushWhy(db, account, input)).toThrow(message);
  expect(pull()).toEqual(before);
  expect(db.prepare("SELECT count(*) AS n FROM users").get()!.n).toBe(1);
});

test("a stored body the schema rejects stops the push", () => {
  createDocs(db).push(user, { docs: [doc({ ...rdl, sets: 0 }, FUTURE + 5)] });
  const before = pull();
  expect(() => pushWhy(db, "Mary Ann", file(text("pull-up"), text("single-leg-rdl")))).toThrow("prescription:a:single-leg-rdl");
  expect(pull()).toEqual(before);
});
