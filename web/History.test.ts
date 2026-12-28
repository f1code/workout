// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import type { Session } from "../core/schema.ts";
import { App } from "./App.tsx";
import { History } from "./History.tsx";
import { openDb, type StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
let root: Root | undefined;

async function unmount() {
  await act(async () => root?.unmount());
  root = undefined;
}
afterEach(async () => {
  await unmount();
  // The history stack lasts the whole file.
  history.replaceState(null, "");
});

type Row = Session["exercises"][number];
const row = (exerciseId: string, values: (number | null)[], weightKg: number | null = null): Row => ({
  exerciseId,
  slot: "strength",
  anchor: true,
  sets: values.length,
  target: 8,
  restSec: 60,
  log: values.map((value) => (value === null ? null : { value, weightKg })),
});

const session = (id: string, startedAt: number, exercises: Row[], trainedMinutes: number | null = 41.6) => ({
  id: `session:${id}`,
  kind: "session",
  body: {
    startedAt,
    finishedAt: trainedMinutes && startedAt + 1,
    pick: { state: { cycleId: "cycle:old", cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 },
    exercises,
    removed: ["plank"],
    trainedMinutes,
  } satisfies Session,
});

const OLD = session("old", NOW - DAY, [row("pull-up", [5, 4])]);
const NEW = session("new", NOW, [row("pull-up", [8, null, 7]), row("single-leg-rdl", [null]), row("gone", [9], 12.5)]);

async function mount(sessions: object[]) {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  const initialDocs = [...parsed.docs, ...sessions].map(
    (doc) => ({ updatedAt: NOW, deleted: false, unsent: true, ...doc }) as StoredDoc,
  );
  const db = await openDb();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(App, { db, initialDocs })));
}

const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const tap = (control: HTMLElement) => act(async () => control.click());
const sessionRow = (id: string) => document.getElementById(`session:${id}`)!;
const pastSets = (name: string) => document.querySelector<HTMLElement>(`[aria-label="Past sets of ${name}"]`)!;
const title = (level: string) => document.querySelector(level)?.textContent;
const detail = () => document.querySelector(".detail")!.textContent;
const exerciseRows = () => [...document.querySelectorAll(".detail li")].map((li) => li.textContent);

async function openHistory(sessions: object[] = [OLD, NEW]) {
  await mount(sessions);
  await tap(button("Settings"));
  await tap(button("View history"));
}

async function goBack(control: HTMLElement = button("Back")) {
  const popped = new Promise((resolve) => addEventListener("popstate", resolve, { once: true }));
  await act(async () => {
    control.click();
    await popped;
  });
}

test("without a finished session, history points to Start workout", async () => {
  await openHistory([session("running", NOW, [row("pull-up", [5])], null), { ...OLD, deleted: true }]);
  expect(title("h1")).toBe("History");
  expect(document.activeElement).toBe(document.querySelector("h1"));
  expect(document.querySelector("main")!.textContent).toContain("Start workout");
  expect(document.querySelector(".columns")).toBeNull();
});

test("sessions show newest first with minutes and logged exercises", async () => {
  await openHistory();
  const rows = [...document.querySelectorAll(".rows button")];
  expect(rows.map(({ id }) => id)).toEqual(["session:new", "session:old"]);
  expect(rows.map((r) => r.textContent!.match(/, (\d+ min, .*)/)![1])).toEqual([
    "42 min, 2 exercises",
    "42 min, 1 exercise",
  ]);
  expect(detail()).toBe("Select a session.");
});

test("a session shows its sets, skipped exercises and the id of a missing exercise", async () => {
  await openHistory();
  await tap(sessionRow("new"));
  expect(title("h3")).toBe("Main");
  expect(exerciseRows()).toEqual([
    "Pull-up8, 7 repsPast sets",
    "Single-leg Romanian deadliftSkippedPast sets",
    "gone12.5 × 9 Past sets",
  ]);
  expect(sessionRow("new").getAttribute("aria-current")).toBe("true");
  expect([...document.querySelectorAll('.detail [aria-haspopup="dialog"]')]).toHaveLength(2);

  await tap(pastSets("gone"));
  expect(title("h2")).toBe("gone");
  expect(document.querySelector('.detail [aria-haspopup="dialog"]')).toBeNull();
});

test("the how-to shows the why of the active cycle, not the session's", async () => {
  const camp = parse(windsurfCamp) as { docs: StoredDoc[] };
  const { body } = camp.docs.find((doc) => doc.kind === "prescription" && doc.body.exerciseId === "pull-up")!;
  await openHistory([OLD, { id: "prescription:old:pull-up", kind: "prescription", body: { ...body, why: "Old" } }]);
  await tap(sessionRow("old"));
  await tap(document.querySelector<HTMLElement>('.detail [aria-haspopup="dialog"]')!);
  expect(document.querySelector("dialog section")!.textContent).toMatch(/^WhyLats/);
});

test("past sets show the best set and every session, or say there are none", async () => {
  await openHistory();
  await tap(sessionRow("old"));
  await tap(pastSets("Pull-up"));
  expect(detail()).toMatch(/^Pull-upBest set8 reps/);
  expect(exerciseRows().map((text) => text!.match(/:\d\d(.*)/)![1])).toEqual(["8, 7 reps", "5, 4 reps"]);

  await goBack();
  await tap(sessionRow("new"));
  await tap(pastSets("Single-leg Romanian deadlift"));
  expect(detail()).toContain("No sets logged yet.");
});

test("Back returns one step and focuses what opened the place left", async () => {
  await openHistory();
  await tap(sessionRow("new"));
  expect(document.activeElement).toBe(document.querySelector("h2"));
  await tap(pastSets("Pull-up"));
  expect(document.activeElement).toBe(document.querySelector("h2"));
  expect(title("h2")).toBe("Pull-up");

  await goBack();
  expect(document.activeElement).toBe(pastSets("Pull-up"));
  await goBack();
  expect(detail()).toBe("Select a session.");
  expect(document.activeElement).toBe(sessionRow("new"));
  await goBack();
  expect(title("h1")).toBe("Settings");
  expect(document.activeElement).toBe(document.querySelector("h1"));
  await goBack();
  expect(button("Start workout")).toBeDefined();
});

test("picking another session while one shows adds no step", async () => {
  await openHistory();
  await tap(sessionRow("new"));
  await tap(sessionRow("old"));
  expect(sessionRow("old").getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(document.querySelector("h2"));
  await goBack();
  expect(detail()).toBe("Select a session.");
});

test("picking a session while past sets show drops their step", async () => {
  await openHistory();
  await tap(sessionRow("new"));
  await tap(pastSets("Pull-up"));
  await goBack(sessionRow("old"));
  expect(exerciseRows()).toHaveLength(1);
  expect(document.activeElement).toBe(document.querySelector("h2"));
  await tap(sessionRow("new"));
  await tap(pastSets("Pull-up"));
  await goBack(sessionRow("new"));
  expect(exerciseRows()).toHaveLength(3);
  await goBack();
  expect(detail()).toBe("Select a session.");
});

test("Back with a how-to open closes only the how-to", async () => {
  await openHistory();
  await tap(sessionRow("new"));
  await tap(document.querySelector<HTMLElement>('.detail [aria-haspopup="dialog"]')!);
  expect(document.querySelector("dialog[open]")).not.toBeNull();
  await goBack();
  expect(document.querySelector("dialog")).toBeNull();
  expect(history.state).toEqual({ screen: "history", session: "session:new" });
  expect(exerciseRows()).toHaveLength(3);
  await goBack();
  expect(detail()).toBe("Select a session.");
});

test("a reload keeps the place", async () => {
  await openHistory();
  await tap(sessionRow("new"));
  await tap(pastSets("Pull-up"));
  await unmount();
  await mount([OLD, NEW]);
  expect(title("h2")).toBe("Pull-up");
  await goBack();
  expect(exerciseRows()).toHaveLength(3);
});

test("a reload keeps Settings, also below History", async () => {
  await openHistory();
  await unmount();
  await mount([OLD, NEW]);
  await goBack();
  expect(title("h1")).toBe("Settings");
  await unmount();
  await mount([OLD, NEW]);
  expect(title("h1")).toBe("Settings");
  await goBack();
  expect(button("Start workout")).toBeDefined();
});

test.each([
  ["an unknown session", { screen: "history", session: "session:gone", exercise: "pull-up" }],
  ["a session of the wrong type", { screen: "history", session: 7 }],
])("%s falls back to the list", async (_, state) => {
  history.replaceState(state, "");
  await mount([NEW]);
  expect(title("h1")).toBe("History");
  expect(detail()).toBe("Select a session.");
});

test("an exercise the session does not hold falls back to the session", async () => {
  history.replaceState({ screen: "history", session: "session:old", exercise: "single-leg-rdl" }, "");
  await mount([OLD]);
  expect(exerciseRows()).toEqual(["Pull-up5, 4 repsPast sets"]);
});

test("Forward to an unknown session focuses the title", async () => {
  await mount([NEW]);
  const state = { screen: "history", session: "session:gone" };
  await act(async () => void dispatchEvent(new PopStateEvent("popstate", { state })));
  expect(detail()).toBe("Select a session.");
  expect(document.activeElement).toBe(document.querySelector("h1"));
});

test("a sync that deletes the session on show focuses the title", async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const show = (docs: object[]) => {
    const place = { screen: "history", session: "session:new" } as const;
    return act(async () => root!.render(createElement(History, { docs: docs as StoredDoc[], place, onPlace() {} })));
  };
  await show([NEW]);
  expect(title("h1 ~ .columns h2")).toBeDefined();
  await show([]);
  expect(document.activeElement).toBe(document.querySelector("h1"));
});

test("without a cycle the stored place is ignored", async () => {
  history.replaceState({ screen: "history" }, "");
  const db = await openDb();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(App, { db, initialDocs: [] })));
  expect(title("h1")).not.toBe("History");
});
