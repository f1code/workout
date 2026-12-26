import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { CycleFile, type LoggedSet, type Session } from "../core/schema.ts";
import { App, Position } from "./App.tsx";
import type { StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

const { cycle } = CycleFile.parse(windsurfCamp);

test.each([
  [0, "0 h of 27 h, Base", ["0%", "0%", "0%"]],
  [605, "10 h 05 of 27 h, Build", ["100%", "12%", "0%"]],
  [1700, "28 h 20 of 27 h, Peak", ["100%", "100%", "100%"]],
])("cycle position at %i min", (position, text, widths) => {
  const html = renderToStaticMarkup(createElement(Position, { cycle, position }));
  expect(html).toContain(`aria-valuetext="${text}"`);
  expect([...html.matchAll(/width:(\d+)[.\d]*%/g)].map((m) => `${m[1]}%`)).toEqual(widths);
});

afterEach(() => vi.unstubAllGlobals());

const NOW = Date.now();
const set: LoggedSet = { value: 5, weightKg: null };

function renderHome(log: Session["exercises"][number]["log"], over: Partial<Session> = {}) {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  const cycleId = parsed.docs.find(({ kind }) => kind === "cycle")!.id;
  const body: Session = {
    startedAt: NOW,
    finishedAt: null,
    pick: { state: { cycleId, cyclePosition: 0, minutes: 30 }, now: NOW, seed: 1, pickerVersion: 1 },
    exercises: [{ exerciseId: "pull-up", slot: "strength", anchor: true, sets: 2, target: 8, restSec: 60, log }],
    removed: [],
    trainedMinutes: null,
    ...over,
  };
  const docs = [...parsed.docs, { id: "session:x", kind: "session", body }];
  const initialDocs = docs.map((doc) => ({ updatedAt: NOW, deleted: false, unsent: true, ...doc }) as StoredDoc);
  const html = renderToStaticMarkup(createElement(App, { db: {} as IDBDatabase, initialDocs }));
  // React splits adjacent texts with comments.
  return html.replaceAll("<!-- -->", "");
}

test("home resumes a session with a logged set", () => {
  const html = renderHome([set, null]);
  expect(html).toContain("Resume workout");
  expect(html).toContain("1 of 2 sets logged, started ");
  expect(html).toContain("Discard session");
  expect(renderHome([null, null])).toContain("Start workout");
  expect(renderHome([null, null])).not.toContain("Session in progress");
  expect(renderHome([null, null])).not.toContain("Discard session");
});

test("home resumes a session with a running timer", () => {
  const timer = { kind: "work", exerciseId: "pull-up", index: 0, seconds: 30, side: null, startsAt: NOW };
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ startedAt: NOW, timer }) });
  expect(renderHome([null, null])).toContain("Resume workout");
});

test("a finished session moves the cycle position", () => {
  const html = renderHome([set, null], { finishedAt: NOW, trainedMinutes: 65 });
  expect(html).toContain("Start workout");
  expect(html).toContain('aria-valuetext="1 h 05 of 27 h, Base"');
});
