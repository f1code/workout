// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import type { Session } from "../core/schema.ts";
import { App } from "./App.tsx";
import { openDb, readAll, type StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
let db: IDBDatabase;

async function unmount() {
  await act(async () => root?.unmount());
  root = undefined;
}
beforeEach(() => void vi.stubGlobal("indexedDB", new IDBFactory()));
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
  // The history stack lasts the whole file.
  history.replaceState(null, "");
});

/** The camp and one exercise outside the cycle. `trained`: minutes of a finished session. */
async function mount(trained?: number) {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  const plank = parsed.docs.find(({ id }) => id === "exercise:plank")!;
  const added = { ...plank, id: "exercise:side-plank", body: { ...plank.body, id: "side-plank", name: "Side plank" } };
  const cycleId = parsed.docs.find(({ kind }) => kind === "cycle")!.id;
  const body: Session = {
    startedAt: 1,
    finishedAt: 2,
    pick: { state: { cycleId, cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 },
    exercises: [{ exerciseId: "plank", slot: "core", anchor: false, sets: 1, target: 30, restSec: 0, log: [null] }],
    removed: [],
    trainedMinutes: trained ?? 0,
  };
  const docs = [...parsed.docs, added, ...(trained ? [{ id: "session:done", kind: "session", body }] : [])];
  const initialDocs = docs.map((doc) => ({ updatedAt: 1, deleted: false, unsent: true, ...doc }) as StoredDoc);
  db = await openDb();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(App, { db, initialDocs })));
}

const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const tap = (control: HTMLElement) => act(async () => control.click());
const row = (id: string) => document.getElementById(`review-${id}`)!;
const names = () => [...document.querySelectorAll(".list .row-name")].map((name) => name.textContent);
const headings = () => [...document.querySelectorAll(".list h2")].map((h2) => h2.textContent);
const status = () => document.querySelector("[role=status]")!.textContent;
const detail = () => document.querySelector(".detail")!.textContent;
const alert = () => document.querySelector("[role=alert]");
const star = () => document.querySelector<HTMLElement>("[aria-label=Favorite]")!;
const select = (label: string) =>
  [...document.querySelectorAll("label")].find((l) => l.textContent!.startsWith(label))!.querySelector("select")!;
const choose = (label: string, value: string) =>
  act(async () => {
    const control = select(label);
    control.value = value;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
const chip = (text: string) =>
  [...document.querySelectorAll<HTMLElement>(".chip")].find((l) => l.textContent === text)!.querySelector("input")!;
const storedDoc = (kind: "exercise" | "prescription", id: string, body: object) =>
  act(() =>
    vi.waitFor(async () => {
      const doc = (await readAll(db)).find((d) => d.kind === kind && d.id.endsWith(`:${id}`));
      expect(doc?.body).toMatchObject(body);
    }),
  );

async function openReview(trained?: number) {
  await mount(trained);
  await tap(button("Settings"));
  await tap(button("Review cycle"));
}

async function goBack() {
  const popped = new Promise((resolve) => addEventListener("popstate", resolve, { once: true }));
  await act(async () => {
    button("Back").click();
    await popped;
  });
}

test("opens on the current phase, grouped by slot", async () => {
  await openReview();
  expect(document.querySelector("h1")!.textContent).toBe("Cycle review");
  expect(document.activeElement).toBe(document.querySelector("h1"));
  expect(select("Show").value).toBe("base");
  expect(headings()).toEqual(["Warmup", "Power", "Strength", "Accessory", "Core", "Conditioning", "Cooldown"]);
  expect(status()).toBe("26 exercises");
  expect(row("pull-up").textContent).toBe("Pull-upGoal, anchor");
  expect(row("easy-elliptical").textContent).toMatch(/Health$/);
  expect(detail()).toBe("Select an exercise.");
});

test("opens on Build once the position is there", async () => {
  await openReview(600);
  expect(select("Show").value).toBe("build");
});

test("filters combine and outlive a visit to a detail, not to Settings", async () => {
  await openReview();
  await choose("Show", "library");
  expect(headings().at(-1)).toBe("Not in this cycle");
  expect(row("side-plank").textContent, "no marks, no line").toBe("Side plank");
  await tap(chip("Anchors"));
  await choose("Focus", "health");
  expect(names()).toEqual(["Goblet squat", "Push-up"]);
  expect(status()).toBe("2 exercises");
  await tap(row("push-up"));
  await goBack();
  expect(names()).toHaveLength(2);
  await tap(chip("Banned"));
  expect(status()).toBe("No exercise matches. Change the filters.");
  await goBack();
  await tap(button("Review cycle"));
  expect(status()).toBe("26 exercises");
});

test("the detail shows the prescription, its title the how-to without actions", async () => {
  await openReview();
  await tap(row("pallof-press"));
  expect(document.activeElement).toBe(document.querySelector(".detail h2"));
  expect(detail()).toMatch(
    /^Pallof pressCore, goal, anchorBase, Build, Peak3 sets of 8–12 reps, each side, 45 s restWhy.+Remove anchorNever again$/,
  );
  await tap(document.querySelector<HTMLElement>(".detail h2 button")!);
  expect(document.querySelector("#sheet-title")!.textContent).toBe("Pallof press");
  expect(document.querySelector("dialog")!.textContent).toMatch(/^Pallof pressWhy/);
  expect(document.querySelector("dialog .star")).toBeNull();
  await tap(button("Close"));

  await tap(row("easy-elliptical"));
  expect(detail()).toContain("Warmup, healthBase");
  expect(button("Make anchor")).toBeUndefined();
  await tap(row("plank"));
  expect(detail()).toContain("Core, health, rotating");
  await choose("Show", "library");
  await tap(row("side-plank"));
  expect(detail()).toBe("Side plankNot in this cycleNever again");
});

test("Back goes from detail to list to Settings; another pick adds no step", async () => {
  await openReview();
  await tap(row("pull-up"));
  await tap(row("plank"));
  expect(row("plank").getAttribute("aria-current")).toBe("true");
  await goBack();
  expect(detail()).toBe("Select an exercise.");
  expect(document.activeElement).toBe(row("plank"));
  await goBack();
  expect(document.querySelector("h1")!.textContent).toBe("Settings");
});

test("Back focuses the title when a mark took the row off the list", async () => {
  await openReview();
  await tap(row("plank"));
  await tap(star());
  await storedDoc("exercise", "plank", { favorite: true });
  await tap(chip("Favorites"));
  await tap(star());
  await storedDoc("exercise", "plank", { favorite: false });
  expect(row("plank")).toBeNull();
  expect(detail(), "filters leave the detail").toContain("Forearm plank");
  await goBack();
  expect(document.activeElement).toBe(document.querySelector("h1"));
});

test("Back with a sheet open closes only the sheet", async () => {
  await openReview();
  await tap(row("plank"));
  await tap(document.querySelector<HTMLElement>(".detail h2 button")!);
  await goBack();
  expect(document.querySelector("dialog")).toBeNull();
  expect(history.state).toEqual({ screen: "review", exercise: "plank" });
  expect(detail()).toContain("Forearm plank");
});

test("a reload keeps the exercise; an unknown one falls back to the list", async () => {
  await openReview();
  await tap(row("plank"));
  await unmount();
  await mount();
  expect(detail()).toContain("Forearm plank");
  await unmount();
  history.replaceState({ screen: "review", exercise: "gone" }, "");
  await mount();
  expect(document.querySelector("h1")!.textContent).toBe("Cycle review");
  expect(detail()).toBe("Select an exercise.");
  await unmount();
  history.replaceState({ screen: "review", exercise: 7 }, "");
  await mount();
  expect(detail()).toBe("Select an exercise.");
});

test("Never again bans and asks the reason; Restore lifts the ban", async () => {
  await openReview();
  await tap(row("dumbbell-swing"));
  const ban = button("Never again");
  await tap(ban);
  expect(document.querySelector("#sheet-title")!.textContent).toMatch(/ banned$/);
  await tap(button("Boring"));
  await storedDoc("exercise", "dumbbell-swing", { ban: { reason: "boring" } });
  await vi.waitFor(() => expect(detail()).toContain("Banned: boring"));
  expect(document.querySelector("dialog")).toBeNull();
  // happy-dom returns no focus on close: a browser returns it to this node.
  expect(button("Restore")).toBe(ban);
  expect(row("dumbbell-swing").querySelector("del")).not.toBeNull();
  expect(row("dumbbell-swing").textContent).toMatch(/Goal, banned$/);
  expect(button("Make anchor (banned)").getAttribute("aria-disabled")).toBe("true");

  await tap(button("Restore"));
  await storedDoc("exercise", "dumbbell-swing", { ban: null });
  expect(button("Never again")).toBe(document.activeElement);
  expect(button("Make anchor").getAttribute("aria-disabled")).toBe("false");
});

test("an anchor change is saved as the user's, either way; a refusal is not saved", async () => {
  await openReview();
  await tap(row("plank"));
  await tap(button("Make anchor"));
  await storedDoc("prescription", "plank", { anchor: true, anchorByUser: true });
  expect(row("plank").textContent).toBe("Forearm plankHealth, anchor");

  await tap(row("dumbbell-swing"));
  await tap(button("Make anchor"));
  const first = alert();
  expect(first!.textContent).toBe("Not changed. At most 6 anchors per phase. Too many in: Base, Build, Peak.");
  await tap(button("Make anchor"));
  expect(alert()).not.toBeNull();
  expect(alert(), "announced again").not.toBe(first);
  expect((await readAll(db)).map(({ id }) => id.split(":").at(-1))).toEqual(["plank"]);

  await tap(row("plank"));
  expect(alert()).toBeNull();
  await tap(button("Remove anchor"));
  await storedDoc("prescription", "plank", { anchor: false, anchorByUser: true });
  expect(button("Make anchor")).toBeDefined();
});

test("a banned anchor can lose its mark, not get it back", async () => {
  await openReview();
  await tap(row("pull-up"));
  await tap(button("Never again"));
  await tap(button("Close"));
  await storedDoc("exercise", "pull-up", { ban: { reason: null } });
  expect(detail()).toContain("Banned");
  button("Remove anchor").focus();
  await tap(button("Remove anchor"));
  await storedDoc("prescription", "pull-up", { anchor: false });
  expect(document.activeElement).toBe(button("Make anchor (banned)"));
  await tap(button("Make anchor (banned)"));
  expect(button("Make anchor (banned)").getAttribute("aria-disabled")).toBe("true");
  await storedDoc("prescription", "pull-up", { anchor: false });
});
