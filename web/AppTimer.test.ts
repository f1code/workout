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
  vi.useRealTimers();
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

/** Fakes only the hold's timeout: the store and React keep real time. */
async function pressFinish(ms: number) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const finish = button("Finish");
  await act(async () => {
    finish.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    vi.advanceTimersByTime(ms);
    finish.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    // A timeout the release left running would fire here.
    vi.advanceTimersByTime(1000);
  });
  vi.useRealTimers();
}

// A count: the tests share one database, so earlier sessions remain in it.
const liveSessions = async (db: IDBDatabase) =>
  (await readAll(db)).filter(({ kind, deleted }) => kind === "session" && !deleted).length;

test("a confirmed hold on Finish discards the session and its timer", async () => {
  const db = await openSession();
  await check(2);
  await storedRest(NOW + 60_000);
  const before = await liveSessions(db);
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  await pressFinish(800);
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  expect(confirm.mock.calls).toEqual([["Discard session? 2 logged sets will not count."]]);
  expect(await liveSessions(db)).toBe(before - 1);
  await vi.waitFor(() => expect(stored()).toBeNull());
});

test("a cancelled hold keeps the session: the release finishes nothing, a keyboard click still does", async () => {
  await openSession();
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  await pressFinish(800);
  await act(async () => button("Finish").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  expect(confirm.mock.calls).toEqual([["Discard session? 1 logged set will not count."]]);
  await act(async () => button("Finish").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
  expect(confirm.mock.calls[1]).toEqual(["Finish? 3 sets not logged."]);
});

test("a failed discard shows the error and keeps the session and its timer", async () => {
  const db = await openSession();
  await check(2);
  await storedRest(NOW + 60_000);
  const before = await liveSessions(db);
  vi.stubGlobal("confirm", () => true);
  failNextSave(db);
  await pressFinish(800);
  await diskFull();
  expect(button("Finish").getAttribute("aria-disabled")).toBe("false");
  expect(await liveSessions(db)).toBe(before);
  expect(stored().timer.kind).toBe("rest");
});

test("a press shorter than the hold raises no dialog", async () => {
  await openSession();
  const confirm = vi.fn();
  vi.stubGlobal("confirm", confirm);
  await pressFinish(799);
  expect(confirm).not.toHaveBeenCalled();
});
