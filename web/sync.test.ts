import { hash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDBFactory } from "fake-indexeddb";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { CycleFile, type Session } from "../core/schema.ts";
import { enrollmentLink, openDb as openServerDb } from "../server/auth.ts";
import { createApp } from "../server/main.ts";
import { type Change, type Doc, mergeDocs, openDb, put, readAll, remove, type StoredDoc } from "./store.ts";
import { awaitsFirstPull, passes, sync, toPush } from "./sync.ts";

const ORIGIN = "https://workout.test";
const { profile } = CycleFile.parse(windsurfCamp);
const aged = (age: number): Change => ({ id: "profile", kind: "profile", body: { ...profile, age } });

const dist = mkdtempSync(join(tmpdir(), "workout-dist-"));
writeFileSync(join(dist, "index.html"), "<h1>Workout</h1>");
const serverDb = openServerDb(":memory:");
const server = createApp(dist, serverDb, ORIGIN);
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  rmSync(dist, { recursive: true });
});
afterEach(() => vi.unstubAllGlobals());

function account(): string {
  const name = randomUUID();
  enrollmentLink(serverDb, ORIGIN, name);
  return serverDb.prepare("SELECT id FROM users WHERE name = ?").get(name)!.id as string;
}

type Send = (path: string, init: RequestInit) => Promise<Response>;

/** A browser with its own sign-in session, database and storage. */
async function device(user: string) {
  const token = randomBytes(32).toString("base64url");
  serverDb
    .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(hash("sha256", token, "buffer"), user, Date.now() + 3_600_000);
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await openDb();
  const items = new Map([["user", user]]);
  const send: Send = (path, init) =>
    fetchReal(base + path, { ...init, headers: { ...init.headers, cookie: `__Host-session=${token}` } });
  const pulled = vi.fn<(docs: StoredDoc[]) => void>();
  return {
    db,
    items,
    send,
    pulled,
    sync(network: Send = send) {
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => items.set(key, value),
      });
      vi.stubGlobal("fetch", network);
      return sync(db, pulled);
    },
    docs: () => readAll(db),
    unsent: async () => (await readAll(db)).filter((doc) => doc.unsent).map(({ id }) => id),
  };
}
const fetchReal = fetch;
const offline: Send = () => Promise.reject(new TypeError("Failed to fetch"));

async function pair() {
  const user = account();
  return [await device(user), await device(user)] as const;
}

function session(finishedAt: number | null): Change {
  const pick = { state: { cycleId: "cycle:x", cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 };
  const body: Session = {
    startedAt: 1,
    finishedAt,
    pick,
    exercises: [
      { exerciseId: "pull-up", slot: "strength", anchor: true, sets: 1, target: 8, restSec: 60, log: [null] },
    ],
    removed: [],
    trainedMinutes: finishedAt && 30,
  };
  return { id: `session:${randomUUID()}`, kind: "session", body };
}

test("edits cross, and the later one wins on both devices", async () => {
  const [phone, laptop] = await pair();
  await put(phone.db, aged(40), 1000);
  expect(await phone.sync()).toBeUndefined();
  expect(await phone.unsent()).toEqual([]);
  await laptop.sync();
  expect(await laptop.docs()).toEqual([{ ...aged(40), updatedAt: 1000, deleted: false, unsent: false }]);
  expect(laptop.pulled).toHaveBeenLastCalledWith(await laptop.docs());

  await put(phone.db, aged(41), 3000);
  await put(laptop.db, aged(42), 2000);
  await phone.sync();
  await laptop.sync();
  await phone.sync();
  expect(await phone.docs()).toMatchObject([{ body: { age: 41 } }]);
  expect(await laptop.docs()).toEqual(await phone.docs());
});

test("edits of the same time end equal on both devices", async () => {
  const [phone, laptop] = await pair();
  await put(phone.db, aged(40), 1000);
  await put(laptop.db, aged(41), 1000);
  await phone.sync();
  await laptop.sync();
  await phone.sync();
  expect(await laptop.docs()).toMatchObject([{ body: { age: 40 }, unsent: false }]);
  expect(await laptop.docs()).toEqual(await phone.docs());
});

test("docs merged from a backup cross", async () => {
  const [phone, laptop] = await pair();
  const { prescriptions, ...body } = CycleFile.parse(windsurfCamp).cycle;
  const cycle: Change = { id: `cycle:${randomUUID()}`, kind: "cycle", body };
  await put(phone.db, cycle, 1000);
  await put(phone.db, aged(40), 1000);
  await phone.sync();
  const backup = [{ ...cycle, updatedAt: 1000 }, { ...aged(41), updatedAt: 2000 }].map((doc) => ({ ...doc, deleted: false }) as Doc);
  expect(await mergeDocs(phone.db, backup)).toMatchObject({ saved: 1 });
  expect(await phone.unsent()).toEqual(["profile"]);
  await phone.sync();
  await laptop.sync();
  expect(await laptop.docs()).toMatchObject([{ id: cycle.id }, { body: { age: 41 } }]);
  expect(await laptop.docs()).toEqual(await phone.docs());
});

test("a delete crosses", async () => {
  const [phone, laptop] = await pair();
  const finished = session(2);
  await put(phone.db, finished);
  await phone.sync();
  await laptop.sync();
  await remove(phone.db, finished.id);
  await phone.sync();
  await laptop.sync();
  expect(await laptop.docs()).toMatchObject([{ id: finished.id, deleted: true }]);
});

test("a running session stays until it is finished or discarded", async () => {
  const [phone, laptop] = await pair();
  const [running, dropped] = [session(null), session(null)];
  await put(phone.db, running);
  await put(phone.db, dropped);
  await phone.sync();
  await laptop.sync();
  expect(await laptop.docs()).toEqual([]);
  expect(await phone.unsent()).toHaveLength(2);

  await put(phone.db, { ...running, body: { ...running.body, finishedAt: 2, trainedMinutes: 30 } } as Change);
  await remove(phone.db, dropped.id);
  await phone.sync();
  await laptop.sync();
  expect((await laptop.docs()).map(({ id, deleted }) => [id, deleted]).sort()).toEqual(
    [[running.id, false], [dropped.id, true]].sort(),
  );
});

test("a failed sync keeps changes unsent, and the next one runs", async () => {
  const [phone] = await pair();
  await put(phone.db, aged(40));
  const failed = phone.sync(offline);
  await expect(failed).rejects.toThrow(TypeError);
  await expect(phone.sync(async () => new Response(null, { status: 502 }))).rejects.toThrow("server answered 502");
  // A page in place of the server's 204, say from a proxy.
  await expect(
    phone.sync((path, init) => (init.method === "POST" ? Promise.resolve(new Response("ok")) : phone.send(path, init))),
  ).rejects.toThrow("server answered 200");
  expect(await phone.unsent()).toEqual(["profile"]);
  await phone.sync();
  expect(await phone.unsent()).toEqual([]);
});

test("an edit made during the push stays unsent", async () => {
  const [phone] = await pair();
  await put(phone.db, aged(40));
  await phone.sync(async (path, init) => {
    if (init.method === "POST") await put(phone.db, aged(41));
    return phone.send(path, init);
  });
  expect(await phone.docs()).toMatchObject([{ body: { age: 41 }, unsent: true }]);
});

test("an unknown kind is reported and keeps the cursor; the other docs are stored", async () => {
  const [phone, laptop] = await pair();
  const future = { id: "plan:1", kind: "plan", body: {}, updatedAt: 1, deleted: false };
  const push = (docs: unknown[]) =>
    phone.send("/api/docs", { method: "POST", headers: { "X-User": phone.items.get("user")! }, body: JSON.stringify({ docs }) });
  await push([future, { ...aged(40), updatedAt: 1, deleted: false }]);
  const finished = session(2);
  await put(laptop.db, finished);
  expect(await laptop.sync()).toBe("outdated");
  expect((await laptop.docs()).map(({ kind }) => kind)).toEqual(["profile", "session"]);
  expect(await laptop.unsent()).toEqual([]);
  expect(laptop.items.has("cursor")).toBe(false);
  expect(awaitsFirstPull()).toBe(true);
});

test("the first pull is done even when the server holds nothing", async () => {
  const [phone] = await pair();
  await phone.sync();
  expect(phone.items.get("cursor")).toBe("0");
  expect(awaitsFirstPull()).toBe(false);
});

test.each([null, "bob"])("a user change to %s during the pull stores nothing", async (next) => {
  const [phone, laptop] = await pair();
  await put(phone.db, aged(40));
  await phone.sync();
  const pull = laptop.sync(async (path, init) => {
    const res = await laptop.send(path, init);
    if (next) laptop.items.set("user", next);
    else laptop.items.clear();
    return res;
  });
  await expect(pull).rejects.toThrow("the user changed");
  expect(await laptop.docs()).toEqual([]);
  expect(laptop.items.has("cursor")).toBe(false);
  expect(laptop.pulled).not.toHaveBeenCalled();
});

test("an ended sign-in session is reported and keeps changes unsent", async () => {
  const [phone] = await pair();
  await put(phone.db, aged(40));
  serverDb.prepare("DELETE FROM sessions WHERE user_id = ?").run(phone.items.get("user")!);
  expect(await phone.sync()).toBe("signed-out");
  expect(await phone.unsent()).toEqual(["profile"]);
});

test("without a stored user nothing is sent", async () => {
  const [phone] = await pair();
  phone.items.clear();
  const network = vi.fn(offline);
  expect(await phone.sync(network)).toBeUndefined();
  expect(network).not.toHaveBeenCalled();
});

test("pushes go in batches the server takes; a refused doc does not hold back the others", async () => {
  const [phone] = await pair();
  // Two bytes per character: the limit counts bytes.
  const withText = (length: number) => {
    const change = session(2) as Extract<Change, { kind: "session" }>;
    return put(phone.db, { ...change, body: { ...change.body, removed: ["é".repeat(length)] } });
  };
  for (let i = 0; i < 5; i++) await withText(100_000);
  const tooBig = await withText(600_000);
  const statuses: number[] = [];
  const problem = await phone.sync(async (path, init) => {
    const res = await phone.send(path, init);
    if (init.method === "POST") statuses.push(res.status);
    return res;
  });
  expect(problem).toBe("refused");
  expect(statuses.filter((status) => status === 413)).toHaveLength(1);
  expect(statuses.filter((status) => status === 204).length).toBeGreaterThanOrEqual(3);
  expect(await phone.unsent()).toEqual([tooBig.id]);
  expect(toPush(await phone.docs())).toHaveLength(1);
});

test("a dropped connection passes, a TypeError from storage does not", async () => {
  const [phone] = await pair();
  const failure = (network?: Send) => phone.sync(network).then(() => undefined, (error: Error) => error);
  const dropped = new ReadableStream({ start: (body) => body.error(new TypeError("network error")) });
  expect(passes((await failure(async () => new Response(dropped)))!)).toBe(true);
  vi.spyOn(phone.db, "transaction").mockImplementationOnce(() => {
    throw new TypeError("a bug");
  });
  expect(passes((await failure())!)).toBe(false);
});
