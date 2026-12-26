// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import type { Session } from "../core/schema.ts";
import { App } from "./App.tsx";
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

async function openSession(row: Partial<Session["exercises"][number]> = {}) {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  const camp = campDocs();
  const cycleId = camp.find(({ kind }) => kind === "cycle")!.id;
  const body = runningSession(cycleId);
  Object.assign(body.exercises[0]!, row);
  const docs = [...camp, { id: `session:${crypto.randomUUID()}`, kind: "session", body }];
  const initialDocs = docs.map((doc) => ({ updatedAt: NOW, deleted: false, unsent: true, ...doc }) as StoredDoc);
  const db = await openDb();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(App, { db, initialDocs })));
  await tap(button("Resume workout"));
  return db;
}

test("the suggested harder variant opens its own how-to", async () => {
  await openSession({ exerciseId: "scapular-pull-up", suggestHarder: true });
  await tap(button("Pull-up"));
  expect(document.querySelector("#sheet-title")!.textContent).toBe("Pull-up");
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
  const initialDocs = await readAll(db);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(App, { db, initialDocs })));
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

test("the sign-out dialog names what the server does not have", async () => {
  serve(() => ({ docs: [], cursor: 0 }));
  const cycle = newerCycle();
  const db = await openStored(cycle);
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
