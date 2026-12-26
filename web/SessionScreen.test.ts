import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import type { Session } from "../core/schema.ts";
import { SessionScreen } from "./Session.tsx";
import type { StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

type Exercises = Session["exercises"];

const exercise = (exerciseId: string, log: Exercises[number]["log"]): Exercises[number] => ({
  exerciseId,
  slot: "strength",
  anchor: true,
  sets: log.length,
  target: 8,
  restSec: 60,
  log,
});

const session = (exercises: Exercises, finishedAt: number | null = null): Session => ({
  startedAt: 1,
  finishedAt,
  pick: { state: { cycleId: "cycle:x", cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 },
  exercises,
  removed: [],
  trainedMinutes: finishedAt && 1,
});

function render(exercises: Exercises, before: Exercises = []) {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  const last = { id: "session:last", kind: "session", body: session(before, 2) };
  const docs = [...parsed.docs, last].map((doc) => ({ updatedAt: 1, deleted: false, unsent: true, ...doc }) as StoredDoc);
  const props = { docs, session: session(exercises), saveError: undefined, finishing: false, onEdit() {}, onFinish() {} };
  // React splits adjacent texts with comments.
  return renderToStaticMarkup(createElement(SessionScreen, props)).replaceAll("<!-- -->", "");
}

test("a partly logged session opens its first exercise with open sets", () => {
  const html = render(
    [exercise("pull-up", [{ value: 5, weightKg: null }]), exercise("single-leg-rdl", [null, null])],
    [exercise("single-leg-rdl", [{ value: 9, weightKg: 12.5 }])],
  );
  const [, collapsed, card] = html.match(/(<button class="row-toggle".*?<\/button>).*?(<li class="card">.*)/s)!;
  expect(collapsed).toContain("Pull-up");
  expect(collapsed).toContain("1 of 1 set logged");
  expect(card).toContain("Single-leg Romanian deadlift");
  expect(card).toContain("12.5 × 9");
  const values = [...card!.matchAll(/class="input"[^>]* value="([^"]*)"/g)].map((m) => m[1]);
  expect(values).toEqual(["12.5", "8", "", "8"]);
  expect(html).toMatch(/<button class="btn btn-primary"[^>]*>Finish</);
});

test("a session without logged sets cannot finish", () => {
  expect(render([exercise("pull-up", [null])])).toMatch(/<button[^>]* disabled=""[^>]*>Finish \(no sets logged\)</);
});
