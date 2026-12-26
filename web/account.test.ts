import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { CycleFile } from "../core/schema.ts";
import { sessionEnded, signInAs, signOut } from "./account.ts";
import { openDb, put, readAll } from "./store.ts";

const { profile } = CycleFile.parse(windsurfCamp);

let db: IDBDatabase;
let items: Map<string, string>;

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  items = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    clear: () => items.clear(),
  });
  db = await openDb();
});

async function train() {
  await put(db, { id: "profile", kind: "profile", body: profile });
  items.set("timer", "running");
}

const answer = (status: number, body?: unknown) =>
  vi.stubGlobal("fetch", async () => new Response(body ? JSON.stringify(body) : null, { status }));
const offline = () => vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));

test("signing in as another user erases local data, as the same user keeps it", async () => {
  await train();
  // The first sign-in on a device erases too.
  expect(await signInAs(db, "ann")).toEqual([]);
  expect([...items]).toEqual([["user", "ann"]]);

  await train();
  expect(await signInAs(db, "ann")).toHaveLength(1);
  expect(items.get("timer")).toBe("running");

  expect(await signInAs(db, "bob")).toEqual([]);
  expect([...items]).toEqual([["user", "bob"]]);
});

test("the session has ended on a 401 or under another user, not when the server is out of reach", async () => {
  items.set("user", "ann");
  answer(200, { user: "ann" });
  expect(await sessionEnded()).toBe(false);
  answer(401);
  expect(await sessionEnded()).toBe(true);
  answer(200, { user: "bob" });
  expect(await sessionEnded()).toBe(true);
  answer(502);
  expect(await sessionEnded()).toBe(false);
  offline();
  expect(await sessionEnded()).toBe(false);
});

test.each([204, 401])("sign out erases after a %i", async (status) => {
  await signInAs(db, "ann");
  await train();
  answer(status);
  await signOut(db);
  expect(await readAll(db)).toEqual([]);
  expect(items.size).toBe(0);
});

test("erase drops the user before the docs: a sync in another tab must see it gone", async () => {
  await signInAs(db, "ann");
  const user: (string | undefined)[] = [];
  const transaction = db.transaction.bind(db);
  vi.spyOn(db, "transaction").mockImplementation((...args) => {
    user.push(items.get("user"));
    return transaction(...args);
  });
  answer(204);
  await signOut(db);
  expect(user).toEqual([undefined]);
});

test("a failed sign out erases nothing", async () => {
  await signInAs(db, "ann");
  await train();
  answer(500);
  await expect(signOut(db)).rejects.toThrow("server answered 500");
  offline();
  await expect(signOut(db)).rejects.toThrow(TypeError);
  expect(await readAll(db)).toHaveLength(1);
  expect([...items.keys()]).toEqual(["user", "timer"]);
});
