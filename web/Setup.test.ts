// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import type { Session } from "../core/schema.ts";
import { Setup } from "./Setup.tsx";
import { liveCycle, type SessionChange } from "./session.ts";
import type { StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const nameOf = new Map(windsurfCamp.library.map(({ id, name }) => [id, name]));

/** `only`: the exercises the cycle prescribes; default all. */
async function open(only?: string[]) {
  let seed = 0;
  vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
    (array as Uint32Array)[0] = ++seed;
    return array;
  });
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  const docs = parsed.docs
    .filter((doc) => doc.kind !== "prescription" || !only || only.includes(doc.body.exerciseId))
    .map((doc) => ({ updatedAt: 1, deleted: false, unsent: true, ...doc }) as StoredDoc);
  let started: Session | undefined;
  const onStart = async ({ body }: SessionChange) => {
    started = body;
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(Setup, { docs, cycle: liveCycle(docs)!, saveError: undefined, onStart })));
  return async () => {
    await tap(button("Start"));
    return started!;
  };
}

const buttons = (within: ParentNode = document) => [...within.querySelectorAll("button")];
const button = (text: string) => buttons().find((b) => b.textContent === text)!;
const labeled = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const tap = (control: HTMLElement) => act(async () => control.click());
const chip = (minutes: string) =>
  tap([...document.querySelectorAll("label")].find((l) => l.textContent === minutes)!.querySelector("input")!);
const names = () => [...document.querySelectorAll(".rows .row-name")].map((e) => e.textContent!);
const status = () => document.querySelector("[role=status]")!.textContent!;
const candidates = () => buttons(document.querySelector("dialog")!).filter((b) => b.classList.contains("candidate"));
const swappable = () => names().find((name) => labeled(`Swap ${name}`))!;

test("each picked exercise has a how-to button with its name and dose", async () => {
  await open();
  const rows = [...document.querySelectorAll(".rows > li")];
  expect(rows).not.toHaveLength(0);
  for (const row of rows) {
    const [name, dose] = row.querySelector("[aria-haspopup=dialog]")!.children;
    expect(labeled(`Remove ${name!.textContent}`)).not.toBeNull();
    expect(dose!.textContent).toMatch(/^\d+ sets? of \d+ /);
  }
});

test("reshuffle shows another session, which the same minutes keep", async () => {
  const start = await open();
  const before = names();
  await tap(button("Reshuffle"));
  const after = names();
  expect(after).not.toEqual(before);
  expect(status()).toMatch(/^About \d+ min$/);
  await chip("60");
  await chip("30");
  expect(names()).toEqual(after);
  const { pick } = await start();
  expect(pick.shown).toHaveLength(1);
  expect(pick).not.toHaveProperty("leftOut");
});

test("reshuffle says when no other main exercise exists, at those minutes only", async () => {
  await open(["goblet-squat"]);
  await tap(button("Reshuffle"));
  expect(status()).toMatch(/^About \d+ min\. Reshuffle found no other main exercise\.$/);
  const [name] = names();
  await tap(labeled(`Remove ${name}`));
  expect(status()).toBe("No exercises in this session. Reshuffle found no other main exercise.");
  await chip("15");
  expect(status()).toBe("No exercises in this session.");
  await tap(labeled(`Add back ${name}`));
  expect(status()).toMatch(/^About \d+ min$/);
});

test("reshuffle keeps removed and swapped-out exercises out", async () => {
  const start = await open();
  const gone = names()[0]!;
  await tap(labeled(`Remove ${gone}`));
  const out = swappable();
  await tap(labeled(`Swap ${out}`));
  await tap(candidates()[0]!);
  for (let i = 0; i < 3; i++) {
    await tap(button("Reshuffle"));
    expect(names()).not.toContain(gone);
    expect(names()).not.toContain(out);
  }
  const { pick, removed, ...body } = await start();
  expect(pick.leftOut!.map((id) => nameOf.get(id))).toEqual([gone, out]);
  expect(removed).toEqual([]);
  expect(body).not.toHaveProperty("swaps");
});

test("a swap takes the row's place, can be swapped again and undone", async () => {
  const start = await open();
  const before = names();
  const first = swappable();
  const at = before.indexOf(first);

  await tap(labeled(`Swap ${first}`));
  expect(candidates().length).toBeGreaterThan(0);
  expect(candidates().length).toBeLessThanOrEqual(3);
  const second = candidates()[0]!.firstChild!.textContent!;
  await tap(candidates()[0]!);
  expect(document.querySelector("dialog")).toBeNull();
  expect(names()).toEqual(before.with(at, second));

  await tap(labeled(`Swap ${second}`));
  expect(candidates().map((c) => c.firstChild!.textContent)).not.toContain(first);
  const third = candidates()[0]!.firstChild!.textContent!;
  await tap(candidates()[0]!);
  expect(names()).toEqual(before.with(at, third));

  await tap(labeled(`Swap ${third}`));
  await tap(button(`Swap back to ${second}`));
  expect(names()).toEqual(before.with(at, second));

  const body = await start();
  expect(body.swaps!.map(({ from, to }) => [nameOf.get(from), nameOf.get(to)])).toEqual([[first, second]]);
  expect(body.exercises.map(({ exerciseId }) => nameOf.get(exerciseId))).toEqual(before.with(at, second));
});

test("a swap moves the estimate and keeps its dose at other minutes", async () => {
  const start = await open();
  const before = names();
  const doseOf = (name: string) =>
    [...document.querySelectorAll(".rows .row-toggle")].find((b) => b.firstChild!.textContent === name)?.lastChild!.textContent;
  // The first swap that changes the rounded minutes; the others are undone.
  let found: { name: string; dose: string } | undefined;
  for (const out of before) {
    const was = status();
    if (!labeled(`Swap ${out}`)) continue;
    await tap(labeled(`Swap ${out}`));
    const [name, dose] = [...candidates()[0]!.children].map((e) => e.textContent!) as [string, string];
    await tap(candidates()[0]!);
    expect(doseOf(name)).toBe(dose);
    if (status() !== was) {
      found = { name, dose };
      break;
    }
    await tap(labeled(`Swap ${name}`));
    await tap(button(`Swap back to ${out}`));
    expect(status()).toBe(was);
  }
  const { name, dose } = found!;
  await chip("45");
  expect(names()).toContain(name);
  expect(doseOf(name)).toBe(dose);
  const row = (await start()).exercises.find(({ exerciseId }) => nameOf.get(exerciseId) === name)!;
  expect(dose).toMatch(new RegExp(`^${row.sets} sets? of ${row.target} `));
});

test("a swapped-in exercise can be removed; removed ones are no candidates", async () => {
  const start = await open();
  const first = swappable();
  await tap(labeled(`Swap ${first}`));
  const second = candidates()[0]!.firstChild!.textContent!;
  await tap(candidates()[0]!);
  await tap(labeled(`Remove ${second}`));
  expect(labeled(`Swap ${second}`)).toBeNull();
  expect(labeled(`Add back ${second}`)).not.toBeNull();
  for (const name of names().filter((name) => labeled(`Swap ${name}`))) {
    await tap(labeled(`Swap ${name}`));
    expect(candidates().map((c) => c.firstChild!.textContent)).not.toContain(second);
    await tap(button("Close"));
  }
  const body = await start();
  expect(body.removed.map((id) => nameOf.get(id))).toEqual([second]);
  expect(body.exercises.map(({ exerciseId }) => nameOf.get(exerciseId))).not.toContain(second);
});

test("removing a row before the closed sheet reports its close", async () => {
  await open();
  const name = swappable();
  await tap(labeled(`Swap ${name}`));
  document.querySelector("dialog")!.addEventListener("close", (event) => event.stopImmediatePropagation(), true);
  await tap(button("Close"));
  await tap(labeled(`Remove ${name}`));
  expect(labeled(`Add back ${name}`)).not.toBeNull();
});

test("without a candidate the control says so", async () => {
  await open(["goblet-squat"]);
  const [name] = names();
  expect(labeled(`No swap for ${name}`)).toMatchObject({ textContent: "No swap", disabled: true });
});

test("a swapped-in exercise without candidates can still be swapped back", async () => {
  await open();
  const at = names().indexOf(swappable());
  let previous = "";
  for (;;) {
    const name = names()[at]!;
    await tap(labeled(`Swap ${name}`));
    if (!candidates().length) break;
    previous = name;
    await tap(candidates()[0]!);
  }
  await tap(button(`Swap back to ${previous}`));
  expect(names()[at]).toBe(previous);
});

test("invalid minutes disable reshuffle and say why", async () => {
  await open();
  await chip("Custom");
  const input = document.querySelector<HTMLInputElement>("input.input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "5");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button("Reshuffle (check minutes)").disabled).toBe(true);
});
