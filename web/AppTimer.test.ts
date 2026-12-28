// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { pick } from "../core/picker.ts";
import type { Exercise, Session } from "../core/schema.ts";
import { App } from "./App.tsx";
import { liveCycle, localDate, pickInput } from "./session.ts";
import { Gate } from "./SignIn.tsx";
import { type Doc, openDb, put, readAll, type StoredDoc } from "./store.ts";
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
  // Else the next app opens on the screen of this entry.
  history.replaceState(null, "");
});

const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const tap = (control: HTMLElement) => act(async () => control.click());
const check = (n: number) => tap(document.querySelector<HTMLElement>(`[aria-label="Set ${n} logged"]`)!);
const stored = () => JSON.parse(localStorage.getItem("timer")!);
const storedRest = (endsAt: number) =>
  vi.waitFor(() => expect(stored()).toEqual({ startedAt: NOW, timer: { kind: "rest", endsAt } }));
const diskFull = () => vi.waitFor(() => expect(document.body.textContent).toContain("disk full"));

function campDocs() {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  return parsed.docs;
}

const runningSession = (cycleId: string): Session => ({
  startedAt: NOW,
  finishedAt: null,
  pick: { state: { cycleId, cyclePosition: 0, minutes: 30 }, now: NOW, seed: 1, pickerVersion: 1 },
  exercises: [
    {
      exerciseId: "pull-up",
      slot: "strength",
      anchor: true,
      // Four: the card collapses once all are logged.
      sets: 4,
      target: 8,
      restSec: 60,
      log: [{ value: 5, weightKg: null }, null, null, null],
    },
  ],
  removed: [],
  trainedMinutes: null,
});

type Row = Session["exercises"][number];

async function mount(db: IDBDatabase, initialDocs: StoredDoc[]) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(App, { db, initialDocs })));
}

/** `swappedOut`: finished sessions before this one that swapped the pull-up out. `more`: further docs. */
async function openSession(row: Partial<Row> = {}, others: Partial<Row>[] = [], removed: string[] = [], swappedOut = 0, more: object[] = []) {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  const camp = campDocs();
  const cycleId = camp.find(({ kind }) => kind === "cycle")!.id;
  const body = runningSession(cycleId);
  const [first] = body.exercises as [Row];
  body.removed = removed;
  body.exercises = [row, ...others].map((over) => ({ ...first, ...over }));
  const earlier = Array.from({ length: swappedOut }, (_, i) => ({
    id: `session:${crypto.randomUUID()}`,
    kind: "session",
    body: { ...body, startedAt: i, finishedAt: i, exercises: [], swaps: [{ from: "pull-up", to: "x" }], trainedMinutes: 0 },
  }));
  const docs = [...camp, ...earlier, { id: `session:${crypto.randomUUID()}`, kind: "session", body }, ...more];
  const initialDocs = docs.map((doc) => ({ updatedAt: NOW, deleted: false, unsent: true, ...doc }) as StoredDoc);
  const db = await openDb();
  await mount(db, initialDocs);
  await tap(button("Resume workout"));
  return db;
}

test("the how-to shows the why of the session's cycle, not of a newer one", async () => {
  const camp = campDocs();
  const cycle = camp.find(({ kind }) => kind === "cycle")!;
  const prescription = camp.find(({ id }) => id.endsWith(":pull-up") && id.startsWith("prescription:"))!;
  await openSession({ exerciseId: "scapular-pull-up", suggestHarder: true }, [], [], 0, [
    { ...cycle, id: "cycle:newer", updatedAt: NOW + 1 },
    { ...prescription, id: "prescription:newer:pull-up", body: { ...prescription.body, why: "Newer" } },
  ]);
  await tap(button("Scapular pull-up"));
  expect(document.querySelector("dialog section")!.textContent).toMatch(/^WhyLower traps/);
  await tap(button("Close"));
  await tap(button("Pull-up"));
  expect(document.querySelector("dialog section")!.textContent).toMatch(/^WhyLats/);
});

test("the suggested harder variant opens its own how-to", async () => {
  await openSession({ exerciseId: "scapular-pull-up", suggestHarder: true });
  await tap(button("Pull-up"));
  expect(document.querySelector("#sheet-title")!.textContent).toBe("Pull-up");
  expect(button("Swap"), "it is not in the session").toBeUndefined();
  expect(button("Never again")).toBeUndefined();
  expect(star()).toBeNull();
});

const failNextSave = (db: IDBDatabase, error = new Error("disk full")) =>
  vi.spyOn(db, "transaction").mockImplementationOnce(() => {
    throw error;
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

const openSettings = () => tap(button("Settings"));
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
  expect(document.body.textContent).toContain("0 of 135 min, last 7 days");
  expect(document.body.textContent).not.toContain("Last session");
  expect(document.activeElement).toBe(document.querySelector("h1"));
  expect(await liveSessions(db)).toBe(before - 1);
  await vi.waitFor(() => expect(stored()).toBeNull());
});

test("home stats follow a finish and the way back, without a reload", async () => {
  await openHomeWithRest();
  await shows("0 of 135 min, last 7 days");
  await shows("The end date shows after your first session");
  await tap(button("Resume workout"));
  answerConfirm(true);
  await tap(button("Finish"));
  await act(() => vi.waitFor(() => expect(stored()).toBeNull()));
  await goHome();
  await shows("Last session: today");
  await shows("At your pace the cycle ends about ");
  expect(document.body.textContent).not.toContain("0 of 135 min,");

  await openSettings();
  await tap(button("View history"));
  vi.mocked(Date.now).mockReturnValue(NOW + 3 * 24 * 60 * 60_000);
  await goHome();
  await shows("Last session: 3 days ago");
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

type Reply = { docs: Doc[]; cursor: number };

/** The server's answers from here on. Null: offline. Returns the kinds of each push, and null for each pull. */
function serve(pull: () => Reply | null, pushStatus = 204) {
  const requests: (string[] | null)[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    requests.push(init?.body ? JSON.parse(init.body as string).docs.map(({ kind }: Doc) => kind) : null);
    const reply = pull();
    if (!reply) throw new TypeError("Failed to fetch");
    if (init?.method === "DELETE") return new Response(null, { status: 500 });
    return init?.method === "POST" ? new Response(null, { status: pushStatus }) : Response.json(reply);
  });
  return requests;
}

const online = () => act(async () => void dispatchEvent(new Event("online")));
const shows = (text: string) => vi.waitFor(() => expect(document.body.textContent).toContain(text));

/** Later than every doc `openSession` holds. */
function newerCycle(): Doc {
  const cycle = campDocs().find((doc) => doc.kind === "cycle")!;
  return { ...cycle, body: { ...cycle.body, goal: "Climb 6b" }, updatedAt: NOW + 1, deleted: false } as Doc;
}

test("a pull keeps the running session from memory, ahead of the database", async () => {
  const db = await openSession();
  // The refresh reads the library from the database.
  for (const doc of campDocs()) await put(db, doc, NOW);
  // Another tab started this one.
  const other = (await readAll(db)).find((doc) => doc.kind === "session")!;
  await put(db, { ...other, id: `session:${crypto.randomUUID()}`, body: { ...other.body, startedAt: NOW + 1 } } as Doc);
  localStorage.setItem("user", "ann");
  serve(() => ({ docs: [newerCycle()], cursor: 1 }));
  failNextSave(db);
  await check(2);
  await diskFull();
  await online();
  await act(() => vi.waitFor(() => expect(localStorage.getItem("cursor")).toBe("1")));
  await goHome();
  await shows("Climb 6b");
  expect(document.body.textContent).toContain("2 of 4 sets logged");
});

test("a newer cycle pulled during setup replaces the pick", async () => {
  await openHomeWithRest();
  answerConfirm(true);
  await tap(button("Discard session"));
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  await tap(button("Start workout"));
  expect(button("Start").disabled).toBe(false);
  localStorage.setItem("user", "ann");
  // Without prescriptions: its pick is empty.
  serve(() => ({ docs: [newerCycle()], cursor: 1 }));
  await online();
  await vi.waitFor(() => expect(button("Start (no exercises)")).toBeDefined());
  expect(document.activeElement).toBe(document.querySelector("h1"));
});

test("a finished session goes to the server at once", async () => {
  await openHomeWithRest();
  await tap(button("Resume workout"));
  localStorage.setItem("user", "ann");
  const requests = serve(() => ({ docs: [], cursor: 0 }));
  answerConfirm(true);
  await tap(button("Finish"));
  await act(() => vi.waitFor(() => expect(requests.flat()).toContain("session")));
});

test("a return to the front pulls", async () => {
  await openSession();
  localStorage.setItem("user", "ann");
  const requests = serve(() => ({ docs: [], cursor: 0 }));
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  await act(() => vi.waitFor(() => expect(requests[0]).toBeNull()));
});

test("home names a sync problem that waiting does not fix, and stays silent offline", async () => {
  await openSession();
  await goHome();
  localStorage.setItem("user", "ann");
  serve(() => null);
  await online();
  expect(document.querySelector("[role=alert]")).toBeNull();
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  await online();
  await shows("Your sign-in session has ended");
  expect(button("Reload")).toBeDefined();
});

test("home names a failure that is neither the connection nor the server's", async () => {
  const db = await openSession();
  await goHome();
  localStorage.setItem("user", "ann");
  vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
  await online();
  expect(document.querySelector("[role=alert]")).toBeNull();
  vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
  await online();
  await shows("Could not sync. Reload and try again. (server answered 403)");
  serve(() => ({ docs: [], cursor: 0 }));
  failNextSave(db);
  await online();
  await shows("Could not sync. Reload and try again. (disk full)");
});

async function openStored(...docs: Doc[]) {
  vi.stubGlobal("indexedDB", new IDBFactory());
  localStorage.setItem("user", "ann");
  const db = await openDb();
  for (const doc of docs) await put(db, doc);
  await mount(db, await readAll(db));
  return db;
}

test("import waits for the first pull", async () => {
  serve(() => null);
  await openStored();
  await shows("No connection.");
  expect(button("Import a file")).toBeUndefined();
  expect(button("Sign out")).toBeDefined();
  serve(() => ({ docs: [{ ...newerCycle(), kind: "plan" } as unknown as Doc], cursor: 1 }));
  await tap(button("Try again"));
  await shows("cannot read some of your data");
  expect(button("Import a file")).toBeUndefined();
  const requests = serve(() => ({ docs: [], cursor: 0 }));
  await online();
  await vi.waitFor(() => expect(button("Import a file")).toBeDefined());
  expect(document.activeElement).toBe(document.querySelector("h1"));
  await tap(button("Load the example cycle"));
  await act(() => vi.waitFor(() => expect(requests.flat()).toContain("cycle")));
});

test("after a first pull, unreadable docs hide import and an ended sign-in session is named", async () => {
  localStorage.setItem("cursor", "0");
  serve(() => ({ docs: [{ ...newerCycle(), kind: "plan" } as unknown as Doc], cursor: 1 }));
  await openStored();
  await shows("cannot read some of your data");
  expect(button("Import a file")).toBeUndefined();
  serve(() => ({ docs: [], cursor: 1 }));
  await online();
  await vi.waitFor(() => expect(button("Import a file")).toBeDefined());
  expect(document.querySelector("[role=alert]")).toBeNull();
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  await online();
  await shows("Your sign-in session has ended");
});

test("sign out stops when its sync brings another screen", async () => {
  serve(() => null);
  const db = await openStored();
  await shows("No connection.");
  const confirm = answerConfirm(true);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  vi.stubGlobal("fetch", async () => {
    await held;
    return Response.json({ docs: [newerCycle()], cursor: 1 });
  });
  await tap(button("Sign out"));
  expect(button("Sign out (please wait)")).toBeDefined();
  // As in a browser: act would hold back the new screen while the sign-out goes on.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  release();
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  // Time for the sign-out to ask.
  await new Promise((resolve) => setTimeout(resolve, 50));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  expect(confirm).not.toHaveBeenCalled();
  expect(await readAll(db)).toHaveLength(1);
});

test("the sign-out dialog names what the server does not have, the refused-sync notice where to export", async () => {
  serve(() => ({ docs: [], cursor: 0 }));
  const cycle = newerCycle();
  const db = await openStored(cycle);
  await openSettings();
  const confirm = answerConfirm(false);
  const signOut = async () => {
    confirm.mockClear();
    await tap(button("Sign out"));
    await act(() => vi.waitFor(() => expect(confirm).toHaveBeenCalled()));
    return (confirm.mock.calls as unknown[][])[0]![0];
  };
  const asked = "Sign out? This deletes all workout data on this device.";
  expect(await signOut(), "the sync before the dialog sent it").toBe(asked);

  await put(db, cycle);
  serve(() => ({ docs: [], cursor: 0 }), 413);
  expect(await signOut()).toBe(`${asked} 1 change is not on the server and will be lost.`);
  await goHome();
  await shows("Export data in Settings to keep a copy.");
  await openSettings();

  await put(db, { id: `session:${crypto.randomUUID()}`, kind: "session", body: runningSession(cycle.id) });
  serve(() => null);
  expect(await signOut()).toBe(
    `${asked} 1 change is not on the server and will be lost. The session in progress will be lost.`,
  );
});

test("the app reloads when another tab signs out or changes the user", async () => {
  serve(() => null);
  localStorage.setItem("user", "ann");
  const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const db = await openDb();
  await act(async () => root!.render(createElement(Gate, { db, initialDocs: [] })));
  const change = (key: string | null) => dispatchEvent(new StorageEvent("storage", { key }));
  change("timer");
  expect(reload).not.toHaveBeenCalled();
  change("user");
  change(null);
  expect(reload).toHaveBeenCalledTimes(2);
});

test("sign out stops when its sync finds docs this version cannot read", async () => {
  localStorage.setItem("cursor", "0");
  serve(() => ({ docs: [], cursor: 0 }));
  const db = await openStored();
  const confirm = answerConfirm(false);
  serve(() => ({ docs: [{ ...newerCycle(), kind: "plan" } as unknown as Doc], cursor: 1 }));
  // act holds back every render that is not forced: the new screen must not wait for React.
  await act(async () => {
    button("Sign out").click();
    await shows("cannot read some of your data");
    // Ends after the sign-out's own read, which comes before its dialog.
    await readAll(db);
  });
  expect(confirm).not.toHaveBeenCalled();
});

test("the first pull blames the connection only for a failed request", async () => {
  serve(() => null);
  const db = await openStored();
  await shows("No connection.");
  serve(() => ({ docs: [], cursor: 0 }));
  failNextSave(db, new TypeError("bad store"));
  await tap(button("Try again"));
  await shows("Could not get your data. Try again. (bad store)");
});

test("no cycle yet names a sync problem above the import buttons", async () => {
  localStorage.setItem("cursor", "0");
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  await openStored();
  await shows("Your sign-in session has ended");
  const actions = document.querySelector(".actions")!;
  expect(actions.firstElementChild!.role).toBe("alert");
  expect([...actions.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Reload",
    "Import a file",
    "Load the example cycle",
    "Sign out",
  ]);
});

const labeled = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const sheetTitle = () => document.querySelector("dialog[open] h2")?.textContent;
const collapsed = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".row-toggle")].find((b) => b.textContent!.startsWith(name))!;
const cardButton = () => document.querySelector<HTMLElement>(".card h3 button")!;
const cardName = () => document.querySelector(".card h3")!.textContent;
const storedSession = async (db: IDBDatabase, edited: (session: Session) => boolean) =>
  vi.waitFor(async () => {
    const found = (await readAll(db)).find((doc) => doc.kind === "session" && edited(doc.body));
    expect(found).toBeDefined();
    return found!.body as Session;
  });
const OPEN: Partial<Row> = { log: [null, null] };
const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const type = (label: string, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(label), text);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
const tapFirstCandidate = async () => {
  const candidate = document.querySelector<HTMLElement>(".candidate")!;
  const name = candidate.firstChild!.textContent!;
  await tap(candidate);
  return name;
};

test("a swap from the how-to opens the new card, is saved at once, and can go back", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  // Opens a session without a logged set.
  localStorage.setItem("timer", JSON.stringify({ startedAt: NOW, timer: { kind: "rest", endsAt: NOW + 60_000 } }));
  // The first row is open too: the swapped-in card opens, not the first open one.
  const db = await openSession({ exerciseId: "plank", ...OPEN }, [OPEN]);
  await tap(button("Skip"));
  await tap(collapsed("Pull-up"));
  await type("Set 1 reps", "99");
  await tap(cardButton());
  expect(sheetTitle()).toBe("Pull-up");
  await tap(button("Swap"));
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  expect(sheetTitle()).toBe("Swap Pull-up");
  const name = await tapFirstCandidate();
  expect(document.querySelector("dialog")).toBeNull();
  expect(cardName()).toBe(name);
  expect(document.activeElement).toBe(document.querySelector(".card h3"));
  const saved = await storedSession(db, ({ swaps }) => !!swaps);
  expect(saved.swaps).toEqual([{ from: "pull-up", to: saved.exercises[1]!.exerciseId }]);

  // Without a logged set or a timer.
  await goHome();
  await tap(button("Resume workout"));
  await tap(collapsed(name));
  await tap(cardButton());
  await tap(button("Swap"));
  await tap(button("Swap back to Pull-up"));
  expect(cardName()).toBe("Pull-up");
  expect(field("Set 1 reps").value).not.toBe("99");
  await storedSession(db, ({ swaps, exercises }) => !swaps && exercises[1]!.exerciseId === "pull-up");
});

test("a skip moves on, leaves the finish dialog, and can be undone", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession({}, [{ exerciseId: "plank", ...OPEN }]);
  await tap(cardButton());
  expect(button("Swap (sets logged)").getAttribute("aria-disabled")).toBe("true");
  await tap([...document.querySelectorAll<HTMLElement>("dialog button")].find((b) => b.textContent === "Skip")!);
  await shows("Skipped, 1 of 4 sets logged");
  expect(cardName()).toMatch(/plank/i);
  expect(document.activeElement).toBe(document.querySelector(".card h3"));
  await storedSession(db, ({ exercises }) => !!exercises[0]!.skipped);
  const confirm = answerConfirm(false);
  await tap(button("Finish"));
  expect(confirm.mock.calls).toEqual([["Finish? 2 sets not logged."]]);
  await goHome();
  await shows("1 of 3 sets logged");
  await tap(button("Resume workout"));
  labeled("Add back Pull-up").focus();
  await tap(labeled("Add back Pull-up"));
  expect(cardName()).toBe("Pull-up");
  expect(document.activeElement).toBe(document.querySelector(".card h3"));
  await storedSession(db, ({ exercises }) => !("skipped" in exercises[0]!));
});

test("swap and skip that cannot act say why and do nothing", async () => {
  const everything = windsurfCamp.library.map(({ id }) => id);
  await openSession(OPEN, [{ exerciseId: "plank", log: [{ value: 30, weightKg: null }] }], everything);
  await tap(cardButton());
  expect(button("No swap").getAttribute("aria-disabled")).toBe("true");
  await tap(button("No swap"));
  expect(sheetTitle()).toBe("Pull-up");
  await tap(button("Close"));
  await tap(collapsed("Forearm plank"));
  await tap(cardButton());
  expect(button("Swap (sets logged)").getAttribute("aria-disabled")).toBe("true");
  await tap(button("Skip (all sets logged)"));
  expect(document.querySelector("dialog[open]")).not.toBeNull();
  expect(document.querySelector("del")).toBeNull();
});

test("with everything skipped and nothing logged the title takes the focus", async () => {
  await openSession({ log: [null] }, [{ exerciseId: "plank", log: [null], skipped: true }]);
  await tap(cardButton());
  await tap(button("Skip"));
  expect(button("Finish (no sets logged)").disabled).toBe(true);
  expect(document.activeElement).toBe(document.querySelector("h1"));
});

test("a set logged under the open swap sheet closes it for good", async () => {
  await openSession({ exerciseId: "hip-flexor-stretch", target: 30, ...OPEN }, [{}]);
  await tap(button("Start set 1"));
  const name = cardName();
  await tap(cardButton());
  await tap(button("Swap"));
  expect(sheetTitle()).toBe(`Swap ${name}`);
  vi.mocked(Date.now).mockReturnValue(NOW + 120_000);
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  expect(document.querySelector("dialog")).toBeNull();
  expect(sides(1)).toEqual([true, true]);
  await tapSide(1, "left");
  expect(document.querySelector("dialog")).toBeNull();
});

const exerciseDoc = async (db: IDBDatabase, id: string) =>
  (await readAll(db)).find((doc) => doc.id === `exercise:${id}`)?.body as Exercise | undefined;
const storedBan = (db: IDBDatabase, id: string, ban: Exercise["ban"]) =>
  act(() => vi.waitFor(async () => expect((await exerciseDoc(db, id))?.ban).toEqual(ban)));
const today = () => localDate(NOW);
const star = () => document.querySelector<HTMLElement>("[aria-label=Favorite]")!;

test("a star is saved, shows at once and leaves the session as it is", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession({}, [{ exerciseId: "plank", ...OPEN }]);
  await tap(cardButton());
  expect(star().getAttribute("aria-pressed")).toBe("false");
  await tap(star());
  await vi.waitFor(() => expect(star().getAttribute("aria-pressed")).toBe("true"));
  expect(sheetTitle()).toBe("Pull-up");
  expect(await readAll(db)).toMatchObject([{ id: "exercise:pull-up", unsent: true, body: { favorite: true, ban: null } }]);
  await tap(star());
  await vi.waitFor(() => expect(star().getAttribute("aria-pressed")).toBe("false"));
  expect((await exerciseDoc(db, "pull-up"))!.favorite).toBe(false);
});

test("a ban without a logged set skips, asks the reason, then offers a swap", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession(OPEN, [{ exerciseId: "plank" }]);
  await tap(cardButton());
  await tap(button("Never again"));
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  expect(sheetTitle()).toBe("Pull-up banned");
  await storedBan(db, "pull-up", { reason: null, date: today() });
  await storedSession(db, ({ exercises }) => !!exercises[0]!.skipped && !exercises[1]!.skipped);
  await tap(button("Too hard"));
  await storedBan(db, "pull-up", { reason: "too hard", date: today() });
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  expect(sheetTitle()).toBe("Swap Pull-up");
  const name = await tapFirstCandidate();
  expect(document.querySelector("dialog")).toBeNull();
  expect(cardName()).toBe(name);
  expect(document.activeElement).toBe(document.querySelector(".card h3"));
  await tap(cardButton());
  await tap(button("Swap"));
  expect(button("Swap back to Pull-up"), "banned").toBeUndefined();
});

test("closing the reason and the swap leaves the banned exercise skipped; Add back keeps the ban; Restore in the how-to lifts it and closes the sheet", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession(OPEN, [{ exerciseId: "plank" }]);
  await tap(cardButton());
  await tap(button("Never again"));
  await tap(button("Close"));
  expect(sheetTitle()).toBe("Swap Pull-up");
  await tap(button("Close"));
  expect(document.querySelector("dialog")).toBeNull();
  await shows("Skipped");
  expect(document.activeElement).toBe(document.querySelector(".card h3"));
  await storedBan(db, "pull-up", { reason: null, date: today() });
  await tap(labeled("Add back Pull-up"));
  await tap(cardButton());
  expect(button("Never again")).toBeUndefined();
  await tap(button("Restore"));
  expect(document.querySelector("dialog")).toBeNull();
  await storedBan(db, "pull-up", null);
});

test("Restore in the reason sheet brings the row back and opens no swap", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession(OPEN, [{ exerciseId: "plank" }]);
  await tap(cardButton());
  await tap(button("Never again"));
  await tap(button("Restore"));
  expect(document.querySelector("dialog")).toBeNull();
  expect(cardName()).toBe("Pull-up");
  expect(document.activeElement).toBe(document.querySelector(".card h3"));
  await storedBan(db, "pull-up", null);
  await storedSession(db, ({ exercises }) => !("skipped" in exercises[0]!));
});

test("a ban with logged sets drops the open ones without a swap; with all logged it skips nothing", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession({}, [{ exerciseId: "plank", log: [{ value: 30, weightKg: null }] }]);
  await tap(cardButton());
  await tap(button("Never again"));
  await tap(button("Close"));
  expect(document.querySelector("dialog")).toBeNull();
  await shows("Skipped, 1 of 4 sets logged");
  await tap(collapsed("Forearm plank"));
  await tap(cardButton());
  await tap(button("Never again"));
  await tap(button("Hurts"));
  expect(document.querySelector("dialog")).toBeNull();
  await storedBan(db, "plank", { reason: "hurts", date: today() });
  const { exercises } = await storedSession(db, () => true);
  expect(exercises.map(({ skipped }) => !!skipped)).toEqual([true, false]);
});

test("a ban stops the exercise's countdown", async () => {
  await openSession({ exerciseId: "hip-flexor-stretch", target: 30, ...OPEN }, [{}]);
  await tap(button("Start set 1"));
  expect(button("Stop")).toBeDefined();
  await tap(cardButton());
  await tap(button("Never again"));
  expect(button("Stop")).toBeUndefined();
});

test("a failed ban shows once the sheets close, outlives a session save, and changes no library exercise", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  // All sets logged: the ban is the only save.
  const db = await openSession({ log: [{ value: 5, weightKg: null }] }, [{ exerciseId: "plank", ...OPEN }]);
  await tap(collapsed("Pull-up"));
  await tap(cardButton());
  failNextSave(db);
  await tap(button("Never again"));
  expect(document.querySelector(".session-error")).toBeNull();
  await tap(button("Close"));
  await shows("Could not save. Reload and try again. (disk full)");
  await tap(collapsed("Forearm plank"));
  await check(1);
  await storedSession(db, ({ exercises }) => !!exercises[1]!.log[0]);
  expect(document.body.textContent).toContain("disk full");
  await tap(collapsed("Pull-up"));
  await tap(cardButton());
  expect(button("Never again")).toBeDefined();
  await tap(button("Close"));

  await goHome();
  expect(document.body.textContent, "home shows it too").toContain("disk full");
  answerConfirm(true);
  await tap(button("Discard session"));
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  await tap(button("Start workout"));
  expect(document.body.textContent, "setup starts clean").not.toContain("disk full");
});

test("the next setup leaves a banned exercise out, without a reload", async () => {
  vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => array);
  await openHomeWithRest();
  answerConfirm(true);
  const names = () => [...document.querySelectorAll(".rows .row-name")].map((e) => e.textContent!);
  await tap(button("Discard session"));
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  await tap(button("Start workout"));
  const before = names();
  await tap(button("Start"));
  await vi.waitFor(() => expect(cardButton()).not.toBeNull());
  const name = cardName()!;
  expect(before).toContain(name);
  await tap(cardButton());
  await tap(button("Never again"));
  await tap(button("Close"));
  await tap(button("Close"));
  await goHome();
  await tap(button("Discard session"));
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  await tap(button("Start workout"));
  expect(names()).not.toContain(name);
  expect(names().length).toBeGreaterThan(0);
});

test("the next setup proposes an exercise for its star, without a reload", async () => {
  vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => array);
  const docs = campDocs().map((doc) => ({ updatedAt: NOW, deleted: false, unsent: true, ...doc }) as StoredDoc);
  const proposes = (docs: StoredDoc[], id: string) =>
    pick({ ...pickInput(docs, liveCycle(docs)!, { now: NOW, seed: 0 }), minutes: 30 }).exercises.some((e) => e.exerciseId === id);
  const starred = (id: string) =>
    docs.map((doc) => (doc.kind === "exercise" && doc.body.id === id ? { ...doc, body: { ...doc.body, favorite: true } } : doc));
  const { id, name } = windsurfCamp.library.find(({ id }) => !proposes(docs, id) && proposes(starred(id), id))!;
  await openSession({ exerciseId: id });
  await tap(cardButton());
  await tap(star());
  await vi.waitFor(() => expect(star().getAttribute("aria-pressed")).toBe("true"));
  await tap(button("Close"));
  await goHome();
  answerConfirm(true);
  await tap(button("Discard session"));
  await vi.waitFor(() => expect(button("Start workout")).toBeDefined());
  await tap(button("Start workout"));
  expect([...document.querySelectorAll(".rows .row-name")].map((e) => e.textContent)).toContain(name);
});

test("a failed star still shows after a ban that saves", async () => {
  const db = await openSession({ log: [{ value: 5, weightKg: null }] }, [{ exerciseId: "plank", ...OPEN }]);
  await tap(collapsed("Pull-up"));
  await tap(cardButton());
  failNextSave(db);
  await tap(star());
  await tap(button("Never again"));
  await storedBan(db, "pull-up", { reason: null, date: today() });
  await tap(button("Close"));
  await shows("disk full");
});

/** Cycle review with the exercise on show. */
const review = async (exerciseId: string) => {
  await goHome();
  await openSettings();
  await tap(button("Review cycle"));
  await tap(document.getElementById(`review-${exerciseId}`)!);
};
const reviewText = () => document.querySelector(".detail")!.textContent;

test("a ban in Cycle review skips the open sets of a session to resume; Restore leaves them skipped", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession({}, [PLANK]);
  await review("pull-up");
  await tap(button("Never again"));
  expect(sheetTitle()).toBe("Pull-up banned");
  await tap(button("Hurts"));
  await storedBan(db, "pull-up", { reason: "hurts", date: today() });
  const { exercises } = await storedSession(db, ({ exercises }) => !!exercises[0]!.skipped);
  expect(exercises.map(({ skipped }) => skipped)).toEqual([true, undefined]);
  await vi.waitFor(() => expect(reviewText()).toContain("Banned: hurts"));
  await tap(button("Restore"));
  await storedBan(db, "pull-up", null);
  await goHome();
  await tap(button("Resume workout"));
  expect(labeled("Add back Pull-up")).not.toBeNull();
});

test("a ban in Cycle review leaves a session past its time limit as it is", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession(OPEN, [{ exerciseId: "plank", log: [null], skipped: true }]);
  await goHome();
  vi.mocked(Date.now).mockReturnValue(NOW + 13 * 3600_000);
  await review("pull-up");
  await tap(button("Never again"));
  await tap(button("Close"));
  await storedBan(db, "pull-up", { reason: null, date: localDate(Date.now()) });
  expect((await readAll(db)).filter(({ kind }) => kind === "session"), "no save").toEqual([]);
  await goHome();
  expect(button("Start workout")).toBeDefined();
});

test("a failed anchor save shows above Back, changes nothing, and is gone on the next visit", async () => {
  const db = await openSession();
  await review("plank");
  failNextSave(db);
  await tap(button("Make anchor"));
  await diskFull();
  expect(button("Make anchor")).toBeDefined();
  expect(document.querySelector(".actions-sticky [role=alert]")).not.toBeNull();
  await tap(document.getElementById("review-pull-up")!);
  await tap(star());
  await vi.waitFor(() => expect(star().getAttribute("aria-pressed")).toBe("true"));
  expect(document.body.textContent, "another mark keeps it").toContain("disk full");
  await goHome();
  await openSettings();
  await tap(button("Review cycle"));
  expect(document.body.textContent).not.toContain("disk full");
});

test("a ban in Cycle review leaves a row with all sets logged as it is", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession({ log: [{ value: 5, weightKg: null }] }, [PLANK]);
  await review("pull-up");
  await tap(button("Never again"));
  await tap(button("Close"));
  await storedBan(db, "pull-up", { reason: null, date: today() });
  expect((await readAll(db)).filter(({ kind }) => kind === "session"), "no save").toEqual([]);
  await goHome();
  await tap(button("Resume workout"));
  expect(labeled("Add back Pull-up")).toBeNull();
});

test("a failed ban in Cycle review shows once the reason sheet closes", async () => {
  const db = await openSession();
  await review("plank");
  failNextSave(db);
  await tap(button("Never again"));
  await act(async () => {});
  expect(document.querySelector("[role=alert]")).toBeNull();
  await tap(button("Close"));
  await diskFull();
  expect(button("Never again")).toBeDefined();
});

test("a failed skip in Cycle review shows once the reason sheet closes, and stays on the next visit", async () => {
  const db = await openSession({}, [PLANK]);
  await review("pull-up");
  // The skip saves first, then the ban.
  failNextSave(db);
  await tap(button("Never again"));
  expect(document.querySelector("[role=alert]")).toBeNull();
  await tap(button("Close"));
  await diskFull();
  await goHome();
  await openSettings();
  await tap(button("Review cycle"));
  expect(document.body.textContent, "the device still misses the skip").toContain("disk full");
});

test("the third swap in a row mid-session offers a ban and keeps the swap", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openSession(OPEN, [{ exerciseId: "plank" }], [], 2);
  const confirm = answerConfirm(true);
  await tap(cardButton());
  await tap(button("Swap"));
  const name = await tapFirstCandidate();
  expect(confirm.mock.calls).toEqual([["Never again Pull-up? You swapped it out 3 sessions in a row."]]);
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  expect(sheetTitle()).toBe("Pull-up banned");
  await tap(button("Boring"));
  await storedBan(db, "pull-up", { reason: "boring", date: today() });
  expect(document.querySelector("dialog")).toBeNull();
  expect(cardName()).toBe(name);
  expect(document.activeElement).toBe(document.querySelector(".card h3"));
  const { exercises } = await storedSession(db, ({ swaps }) => !!swaps);
  expect(exercises[0]).not.toHaveProperty("skipped");
});

test("mid-session, an exercise swapped in is swapped out again without a question", async () => {
  await openSession({ exerciseId: "scapular-pull-up", ...OPEN }, [{ exerciseId: "plank" }], [], 2);
  const confirm = answerConfirm(false);
  await tap(cardButton());
  await tap(button("Swap"));
  await tap([...document.querySelectorAll<HTMLElement>(".candidate")].find((c) => c.firstChild!.textContent === "Pull-up")!);
  expect(cardName()).toBe("Pull-up");
  await tap(cardButton());
  await tap(button("Swap"));
  const name = await tapFirstCandidate();
  expect(cardName()).toBe(name);
  expect(confirm).not.toHaveBeenCalled();
});

test.each([[1, 0], [3, 0], [5, 1]])("a swap after %i swapped-out sessions asks %i times", async (before, asked) => {
  await openSession(OPEN, [{ exerciseId: "plank" }], [], before);
  const confirm = answerConfirm(false);
  await tap(cardButton());
  await tap(button("Swap"));
  await tapFirstCandidate();
  expect(confirm).toHaveBeenCalledTimes(asked);
  expect(document.querySelector("dialog")).toBeNull();
});

const box = (n: number, side: string) => field(`Set ${n} ${side}`);
const sides = (n: number) => [box(n, "left").checked, box(n, "right").checked];
const tapSide = (n: number, side: "left" | "right") => tap(box(n, side));
const seconds = (n: number) => field(`Set ${n} seconds`);
const barText = () => document.querySelector(".timer-run")?.textContent;
/** The app's clock, in seconds after the start. */
const clockAt = async (after: number) => {
  vi.mocked(Date.now).mockReturnValue(NOW + after * 1000);
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
};

/** Waits for the write: a late one would reach the next test. */
const barSays = async (text: string, kind: "rest" | "work") => {
  expect(barText()).toContain(text);
  await vi.waitFor(() => expect(stored()?.timer.kind).toBe(kind));
};
/** One logged and one open set. */
const PLANK: Partial<Row> = { exerciseId: "plank", log: [{ value: 9, weightKg: null }, null] };
const openStretch = (log: Row["log"] = [null, null]) =>
  openSession({ exerciseId: "hip-flexor-stretch", target: 30, log }, [PLANK]);
const finishAsks = async (question: string) => {
  const confirm = answerConfirm(false);
  await tap(button("Finish"));
  expect(confirm.mock.calls).toEqual([[question]]);
};

test.each([["left", "right"], ["right", "left"]] as const)("%s first: the second check logs the set and starts the rest", async (first, second) => {
  await openStretch();
  await tapSide(1, first);
  expect(sides(1)).toEqual([first === "left", first === "right"]);
  expect(seconds(1).readOnly).toBe(false);
  expect(barText()).toBeUndefined();
  await finishAsks("Finish? 3 sets not logged.");
  expect(button(`Start set 1, ${second} side`)).toBeDefined();
  await tapSide(1, second);
  expect(sides(1)).toEqual([true, true]);
  expect(seconds(1).readOnly).toBe(true);
  await barSays("Rest", "rest");
  expect(button("Start set 2")).toBeDefined();
});

test("the second check of the last set opens the next exercise", async () => {
  await openStretch([null]);
  await tapSide(1, "right");
  expect(cardName()).toBe("Half-kneeling hip flexor stretch");
  await tapSide(1, "left");
  expect(cardName()).toBe("Forearm plank");
  await barSays("Rest", "rest");
});

test("a first check keeps a running rest", async () => {
  await openStretch();
  await tapSide(1, "left");
  await tapSide(1, "right");
  await clockAt(20);
  await tapSide(2, "left");
  await barSays("Rest0:40", "rest");
});

test.each(["left", "right"] as const)("uncheck %s of a logged set: the set opens, the other side stays checked", async (side) => {
  await openStretch([{ value: 20, weightKg: null }, null]);
  await tapSide(1, side);
  expect(sides(1)).toEqual([side === "right", side === "left"]);
  expect(seconds(1).value).toBe("20");
  await finishAsks("Finish? 3 sets not logged.");
  await tapSide(1, side === "left" ? "right" : "left");
  expect(sides(1)).toEqual([false, false]);
});

test("invalid seconds show at the first check, which does not count", async () => {
  await openStretch();
  await type("Set 1 seconds", "0");
  await tapSide(1, "right");
  expect(document.querySelector("[role=alert]")!.textContent).toBe("Enter whole seconds above 0.");
  expect(sides(1)).toEqual([false, false]);
});

test("a countdown checks left when its run ends, right when the set logs", async () => {
  await openStretch();
  await tap(button("Start set 1"));
  await clockAt(10);
  expect(barText()).toContain("Set 1, left side");
  await clockAt(17);
  await tap(button("Stop"));
  expect(sides(1)).toEqual([true, false]);
  expect(seconds(1).value).toBe("12");
  await clockAt(23);
  expect(barText()).toContain("Set 1, right side");
  await clockAt(34);
  expect(sides(1)).toEqual([true, true]);
  expect(seconds(1).value).toBe("12");
  await barSays("Rest", "rest");
});

test("Stop in right's lead-in keeps left and its time, also after a visit to Home", async () => {
  await openStretch();
  await tap(button("Start set 1"));
  await clockAt(17);
  await tap(button("Stop"));
  await goHome();
  await tap(button("Resume workout"));
  await tap(button("Stop"));
  expect(barText()).toBeUndefined();
  expect(sides(1)).toEqual([true, false]);
  expect(seconds(1).value).toBe("12");
  expect(button("Start set 1, right side")).toBeDefined();
});

test.each([["left", "right"], ["right", "left"]] as const)("with %s checked, Start runs %s only, then logs the set", async (done, runs) => {
  await openStretch();
  await tapSide(1, done);
  await tap(button(`Start set 1, ${runs} side`));
  await clockAt(10);
  expect(barText()).toContain(`Set 1, ${runs} side`);
  await clockAt(35);
  expect(sides(1)).toEqual([true, true]);
  await barSays("Rest", "rest");
});

test("a visit to Home keeps the right check while the left countdown runs", async () => {
  await openStretch();
  await type("Set 1 seconds", "20");
  await tapSide(1, "right");
  await tap(button("Start set 1, left side"));
  await goHome();
  await tap(button("Resume workout"));
  expect(sides(1)).toEqual([false, true]);
  expect(seconds(1).value).toBe("20");
  await clockAt(25);
  expect(sides(1)).toEqual([true, true]);
  await barSays("Rest", "rest");
});

test("a check on the running set stops its countdown, unless the seconds are invalid", async () => {
  await openStretch();
  await tap(button("Start set 1"));
  await type("Set 1 seconds", "");
  await tapSide(1, "left");
  expect(button("Stop")).toBeDefined();
  await type("Set 1 seconds", "30");
  await tapSide(1, "left");
  expect(barText()).toBeUndefined();
  expect(sides(1)).toEqual([true, false]);

  await tap(button("Start set 1, right side"));
  await tapSide(1, "left");
  expect(barText(), "an uncheck").toBeUndefined();
  expect(sides(1)).toEqual([false, false]);

  await tapSide(1, "left");
  await tap(button("Start set 1, right side"));
  await tapSide(1, "right");
  await barSays("Rest", "rest");
});

test("a check on another set leaves the countdown running", async () => {
  await openStretch();
  await tap(button("Start set 1"));
  await tapSide(2, "left");
  expect(barText()).toContain("Get ready");
  await tapSide(2, "right");
  await barSays("Get ready", "work");
});

test("a half-checked set resets on a visit to Home", async () => {
  await openStretch();
  await tapSide(1, "left");
  await goHome();
  await tap(button("Resume workout"));
  expect(sides(1)).toEqual([false, false]);
});

const kg = (n: number) => field(`Set ${n} weight in kg`);
const alertText = () => document.querySelector("[role=alert]")?.textContent;
const openCarry = (row: Partial<Row> = {}) =>
  openSession({ exerciseId: "suitcase-carry", target: 30, weightKg: 12, log: [null, null], ...row }, [PLANK]);
const storedLog = async (db: IDBDatabase, log: Row["log"]) => {
  const { exercises } = await storedSession(db, ({ exercises }) => exercises[0]!.log.some(Boolean));
  expect(exercises[0]!.log).toEqual(log);
};

test("Start on a carry needs a weight and seconds", async () => {
  await openCarry({ weightKg: null });
  expect(kg(1).value).toBe("");
  await tap(button("Start set 1"));
  expect(alertText()).toBe("Enter a weight above 0 kg.");
  expect(barText()).toBeUndefined();
  await type("Set 1 weight in kg", "12,5");
  await type("Set 1 seconds", "0");
  await tap(button("Start set 1"));
  expect(alertText()).toBe("Enter whole seconds above 0.");
  expect(barText()).toBeUndefined();
  await type("Set 1 seconds", "20");
  await tap(button("Start set 1"));
  await barSays("Get ready", "work");
  expect(stored().timer).toMatchObject({ weightKg: 12.5, seconds: 20 });
});

test("a carry logs the weight from Start, not a later edit, at zero", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openCarry();
  await type("Set 1 weight in kg", "14");
  await tap(button("Start set 1"));
  await type("Set 1 weight in kg", "99");
  await clockAt(36);
  expect(sides(1)).toEqual([true, false]);
  expect(kg(1).value).toBe("14");
  await type("Set 1 weight in kg", "99");
  await clockAt(71);
  expect(sides(1)).toEqual([true, true]);
  expect([kg(1).value, kg(2).value]).toEqual(["14", "14"]);
  await barSays("Rest", "rest");
  await storedLog(db, [{ value: 30, weightKg: 14 }, null]);
});

test("Stop logs the weight from Start", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openCarry();
  await tapSide(1, "left");
  await tap(button("Start set 1, right side"));
  await type("Set 1 weight in kg", "99");
  await clockAt(17);
  await tap(button("Stop"));
  await barSays("Rest", "rest");
  await storedLog(db, [{ value: 12, weightKg: 12 }, null]);
});

test("a carry's countdown keeps its weight over a visit to Home", async () => {
  await openCarry({ weightKg: null });
  await type("Set 1 weight in kg", "16");
  await type("Set 1 seconds", "20");
  await tap(button("Start set 1"));
  await goHome();
  await tap(button("Resume workout"));
  expect([kg(1).value, seconds(1).value]).toEqual(["16", "20"]);
  expect(sides(1)).toEqual([false, false]);
  await clockAt(51);
  expect(kg(1).value).toBe("16");
  await barSays("Rest", "rest");
});

test("a carry checked by hand logs weight and seconds; a blank weight shows at the first check", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openCarry({ weightKg: null });
  await tapSide(1, "left");
  expect(alertText()).toBe("Enter a weight above 0 kg.");
  expect(sides(1)).toEqual([false, false]);
  await type("Set 1 weight in kg", "10");
  await tapSide(1, "left");
  await tapSide(1, "right");
  await barSays("Rest", "rest");
  await storedLog(db, [{ value: 30, weightKg: 10 }, null]);
});

test("a carry's countdown keeps its weight over a reload, and logs it", async () => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  serve(() => null);
  const camp = campDocs();
  const body = runningSession(camp.find(({ kind }) => kind === "cycle")!.id);
  const [row] = body.exercises as [Row];
  body.exercises = [{ ...row, exerciseId: "suitcase-carry", target: 30, log: [null, null] }, { ...row, ...PLANK }];
  const db = await openStored(...([...camp, { id: `session:${crypto.randomUUID()}`, kind: "session", body }] as Doc[]));
  await tap(button("Resume workout"));
  await type("Set 1 weight in kg", "16");
  await type("Set 1 seconds", "20");
  await tap(button("Start set 1"));
  await barSays("Get ready", "work");
  await act(async () => root!.unmount());
  await mount(db, await readAll(db));
  await tap(button("Resume workout"));
  expect([kg(1).value, seconds(1).value]).toEqual(["16", "20"]);
  await clockAt(51);
  await barSays("Rest", "rest");
  await storedLog(db, [{ value: 20, weightKg: 16 }, null]);
});

// Shared: the app keeps its last context from test to test.
const contexts: { state: string; currentTime: number }[] = [];
const suspend = vi.fn(async () => {});

/** A session with a running rest and a fake audio context. */
async function openWithAudio() {
  vi.stubGlobal("AudioContext", class {
    state = "running";
    currentTime = 0;
    constructor() {
      contexts.push(this);
    }
    resume = async () => {};
    suspend = suspend;
    close = async () => {};
  });
  await openSession();
  await check(2);
  contexts.at(-1)!.state = "running";
  // The last test left a later time.
  await comeBack();
}

const notice = () => document.querySelector(".sound-off");
const later = (ms: number) => {
  vi.spyOn(Date, "now").mockReturnValue(NOW + ms);
  // One real tick.
  return act(() => new Promise((resolve) => setTimeout(resolve, 300)));
};
const comeBack = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));

test("with a dead audio context the running bar says so, not under a sheet; a tap makes a new one and keeps the focus in the bar", async () => {
  await openWithAudio();
  expect(notice()).toBeNull();
  contexts.at(-1)!.state = "interrupted";
  await later(2_000);
  expect(notice()!.textContent).toBe("Sound off.Turn sound on");
  const before = contexts.length;
  button("Turn sound on").focus();
  await tap(button("Turn sound on"));
  expect(notice()).toBeNull();
  expect(document.activeElement).toBe(document.querySelector("[role=timer]"));
  expect(contexts).toHaveLength(before + 1);
  await tap(button("Pull-up"));
  contexts.at(-1)!.state = "interrupted";
  await later(4_000);
  expect(notice()).toBeNull();
  await tap(button("Close"));
  expect(contexts, "a tap in the sheet repairs too").toHaveLength(before + 2);
});

test("after a return a dead audio context gets a second to recover, a stopped clock a restart without a tap", async () => {
  await openWithAudio();
  contexts.at(-1)!.state = "interrupted";
  await later(2_000);
  expect(notice()).not.toBeNull();
  await comeBack();
  expect(notice()).toBeNull();
  await later(3_000);
  expect(notice()).not.toBeNull();

  suspend.mockClear();
  contexts.at(-1)!.state = "running";
  await comeBack();
  await later(4_000);
  expect(suspend).toHaveBeenCalledOnce();
});

test("Import backup merges into a running app, keeps the session, and names what it refuses", async () => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openDb();
  const docs = campDocs().map((doc) => ({ ...doc, updatedAt: NOW, deleted: false }) as Doc);
  const cycle = docs.find(({ kind }) => kind === "cycle")!;
  for (const doc of docs) await put(db, doc, NOW);
  await put(db, { id: `session:${crypto.randomUUID()}`, kind: "session", body: runningSession(cycle.id) }, NOW);
  await mount(db, await readAll(db));
  await openSettings();

  const pickFile = async (name: string, content: unknown) => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File([JSON.stringify(content)], name)] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  const alert = () => document.querySelector('[role="alert"]')?.textContent;
  const backup = (docs: Doc[]) => ({ format: "workout-backup", version: 1, docs });
  expect(button("Import backup")).toBeDefined();

  await pickFile("cycle.json", windsurfCamp);
  await vi.waitFor(() => expect(alert()).toContain("This is not a backup"));

  await pickFile("other.json", backup([{ ...cycle, id: `cycle:${crypto.randomUUID()}` } as Doc]));
  await vi.waitFor(() => expect(alert()).toMatch(/^other.json has 1 problem.*active cycle is not the one/));

  const goal = { ...cycle, updatedAt: NOW + 1, body: { ...cycle.body, goal: "Merged goal" } } as Doc;
  localStorage.setItem("user", "ann");
  const requests = serve(() => ({ docs: [], cursor: 0 }));
  await pickFile("good.json", backup([goal]));
  const status = () => document.querySelector('[role="status"]')!.textContent;
  await vi.waitFor(() => expect(status()).toBe("Imported good.json"));
  expect(alert()).toBeUndefined();
  await act(() => vi.waitFor(() => expect(requests.flat()).toContain("cycle")));

  await pickFile("good.json", backup([goal]));
  await vi.waitFor(() => expect(status()).toBe("Nothing new in good.json"));

  await goHome();
  expect(document.querySelector("h1")!.textContent).toBe("Merged goal");
  expect(button("Resume workout")).toBeDefined();
});

test("Settings lists its actions, takes the focus, and exports the data", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openDb();
  for (const doc of campDocs()) await put(db, doc);
  await mount(db, await readAll(db));
  await openSettings();
  expect(document.activeElement).toBe(document.querySelector("h1"));
  expect([...document.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "View history",
    "Review cycle",
    "Export data",
    "Import backup",
    "Sign out",
    "Back",
  ]);

  failNextSave(db);
  await tap(button("Export data"));
  await shows("Could not export. Reload and try again. (disk full)");

  const blobs: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => (blobs.push(blob as Blob), "blob:x"));
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await tap(button("Export data"));
  await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
  expect(JSON.parse(await blobs[0]!.text()).docs).toHaveLength(campDocs().length);
  expect(document.querySelector("[role=alert]")).toBeNull();
});
