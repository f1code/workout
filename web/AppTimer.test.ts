// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import type { Session } from "../core/schema.ts";
import { App } from "./App.tsx";
import { openDb, readAll, type StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const NOW = 1_800_000_000_000;
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const tap = (control: HTMLElement) => act(async () => control.click());
const check = (n: number) => tap(document.querySelector<HTMLElement>(`[aria-label="Set ${n} logged"]`)!);
const stored = () => JSON.parse(localStorage.getItem("timer")!);
const storedRest = (endsAt: number) =>
  vi.waitFor(() => expect(stored()).toEqual({ startedAt: NOW, timer: { kind: "rest", endsAt } }));
const diskFull = () => vi.waitFor(() => expect(document.body.textContent).toContain("disk full"));

async function openSession() {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  const cycleId = parsed.docs.find(({ kind }) => kind === "cycle")!.id;
  const set = { value: 5, weightKg: null };
  const body: Session = {
    startedAt: NOW,
    finishedAt: null,
    pick: { state: { cycleId, cyclePosition: 0, minutes: 30 }, now: NOW, seed: 1, pickerVersion: 1 },
    exercises: [
      // Four sets: the card collapses once all are logged.
      { exerciseId: "pull-up", slot: "strength", anchor: true, sets: 4, target: 8, restSec: 60, log: [set, null, null, null] },
    ],
    removed: [],
    trainedMinutes: null,
  };
  const docs = [...parsed.docs, { id: `session:${crypto.randomUUID()}`, kind: "session", body }];
  const initialDocs = docs.map((doc) => ({ updatedAt: NOW, deleted: false, unsent: true, ...doc }) as StoredDoc);
  const db = await openDb();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(App, { db, initialDocs })));
  await tap(button("Resume workout"));
  return db;
}

const failNextSave = (db: IDBDatabase) =>
  vi.spyOn(db, "transaction").mockImplementationOnce(() => {
    throw new Error("disk full");
  });

test("a failed log save holds the timer write back until a log save succeeds", async () => {
  const db = await openSession();
  failNextSave(db);
  await check(2);
  await diskFull();
  expect(button("Skip")).toBeDefined();
  expect(stored()).toBeNull();
  await tap(button("+15 s"));
  expect(stored()).toBeNull();
  await check(3);
  await storedRest(NOW + 60_000);
});

test("a failed finish does not hold the timer write back", async () => {
  const db = await openSession();
  await check(2);
  await storedRest(NOW + 60_000);
  vi.stubGlobal("confirm", () => true);
  failNextSave(db);
  await tap(button("Finish"));
  await diskFull();
  await tap(button("+15 s"));
  await storedRest(NOW + 75_000);
});

const goHome = () => act(async () => void dispatchEvent(new PopStateEvent("popstate")));

// A count: the tests share one database, so earlier sessions remain in it.
const liveSessions = async (db: IDBDatabase) =>
  (await readAll(db)).filter(({ kind, deleted }) => kind === "session" && !deleted).length;

/** Home with two logged sets and a running rest, both stored. */
async function openHomeWithRest() {
  const db = await openSession();
  await check(2);
  await storedRest(NOW + 60_000);
  await goHome();
  return { db, before: await liveSessions(db) };
}

function answerConfirm(answer: boolean) {
  const confirm = vi.fn(() => answer);
  vi.stubGlobal("confirm", confirm);
  return confirm;
}

test("a confirmed discard deletes the session and its timer", async () => {
  const { db, before } = await openHomeWithRest();
  const confirm = answerConfirm(true);
  await tap(button("Discard session"));
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  expect(confirm.mock.calls).toEqual([["Discard session? 2 logged sets will not count."]]);
  expect(document.body.textContent).not.toContain("Session in progress");
  expect(button("Discard session")).toBeUndefined();
  expect(document.activeElement).toBe(document.querySelector("h1"));
  expect(await liveSessions(db)).toBe(before - 1);
  await vi.waitFor(() => expect(stored()).toBeNull());
});

test("a cancelled discard keeps the session and its timer", async () => {
  const { db, before } = await openHomeWithRest();
  answerConfirm(false);
  await tap(button("Discard session"));
  expect(button("Resume workout")).toBeDefined();
  expect(await liveSessions(db)).toBe(before);
  expect(stored().timer.kind).toBe("rest");
});

test("a failed discard shows the error, keeps the session and its timer, and can be retried", async () => {
  const { db, before } = await openHomeWithRest();
  answerConfirm(true);
  failNextSave(db);
  await tap(button("Discard session"));
  await diskFull();
  expect(button("Resume workout")).toBeDefined();
  expect(await liveSessions(db)).toBe(before);
  expect(stored().timer.kind).toBe("rest");
  await tap(button("Discard session"));
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
});

test("the discard dialog counts one set, or says that none is logged", async () => {
  await openSession();
  const confirm = answerConfirm(false);
  await goHome();
  await tap(button("Discard session"));
  await tap(button("Resume workout"));
  // The rest from set 2 outlives both sets.
  await check(2);
  await check(2);
  await check(1);
  await goHome();
  await tap(button("Discard session"));
  expect(confirm.mock.calls).toEqual([
    ["Discard session? 1 logged set will not count."],
    ["Discard session? No sets logged."],
  ]);
});

test("a resume during the delete takes the history entry back", async () => {
  await openHomeWithRest();
  answerConfirm(true);
  const back = vi.spyOn(history, "back").mockImplementation(() => {});
  await act(async () => {
    button("Discard session").click();
    button("Resume workout").click();
  });
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  expect(back).toHaveBeenCalledOnce();
});
