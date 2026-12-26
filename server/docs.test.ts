import { hash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { enrollmentLink, openDb } from "./auth.ts";
import { createApp } from "./main.ts";

const ORIGIN = "https://workout.test";
const HOUR_MS = 3_600_000;

const dist = mkdtempSync(join(tmpdir(), "workout-dist-"));
writeFileSync(join(dist, "index.html"), "<h1>Workout</h1>");
const db = openDb(":memory:");
const server = createApp(dist, db, ORIGIN);
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}/api/docs`;
});

afterAll(() => {
  server.close();
  rmSync(dist, { recursive: true });
});

type Doc = { id: string; kind: string; body: object; updatedAt: number; deleted: boolean };

const doc = (id: string, updatedAt: number, body: object = {}, deleted = false): Doc => ({
  id,
  kind: id.split(":")[0]!,
  body,
  updatedAt,
  deleted,
});

function account(name: string): string {
  enrollmentLink(db, ORIGIN, name);
  return db.prepare("SELECT id FROM users WHERE name = ?").get(name)!.id as string;
}

/** A browser with its own sign-in session and cursor. */
function device(user: string) {
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    hash("sha256", token, "buffer"),
    user,
    Date.now() + HOUR_MS,
  );
  const headers = { cookie: `__Host-session=${token}`, "x-user": user };
  return {
    headers,
    cursor: 0,
    push: (...docs: unknown[]) => fetch(base, { method: "POST", headers, body: JSON.stringify({ docs }) }),
    async pull(): Promise<Doc[]> {
      const res = await fetch(`${base}?cursor=${this.cursor}`, { headers });
      const { docs, cursor } = await res.json();
      this.cursor = cursor;
      return docs;
    },
  };
}

const stored = (user: string) => db.prepare("SELECT count(*) AS n FROM docs WHERE user_id = ?").get(user)!.n;

test("edits cross both ways, and the later edit wins", async () => {
  const ann = account("ann");
  const [phone, laptop] = [device(ann), device(ann)];
  const profile = doc("profile", 1000, { level: "novice" });
  const session = doc("session:1", 1000, { sets: 3 });
  expect((await phone.push(profile, session)).status).toBe(204);
  expect(await laptop.pull()).toEqual([profile, session]);

  const edited = doc("profile", 2000, { level: "advanced" });
  expect((await laptop.push(edited)).status).toBe(204);
  expect(await phone.pull()).toEqual([session, edited]);

  const [earlier, sameTime] = [doc("profile", 1500, { level: "earlier" }), doc("profile", 2000, { level: "same" })];
  expect((await phone.push(earlier, sameTime)).status).toBe(204);
  expect(await laptop.pull()).toEqual([edited]);
  expect(await laptop.pull()).toEqual([]);
  expect(await phone.pull()).toEqual([]);

  const latest = db.prepare("SELECT max(expires_at) AS at FROM sessions WHERE user_id = ?").get(ann)!.at;
  expect(latest, "push and pull renew no sign-in session").toBeLessThanOrEqual(Date.now() + HOUR_MS);
});

test("a delete travels and stays for a device that comes back late", async () => {
  const bob = account("bob");
  const [phone, laptop] = [device(bob), device(bob)];
  await phone.push(doc("session:1", 1000, { sets: 3 }));
  await laptop.pull();
  const deleted = doc("session:1", 2000, { sets: 3 }, true);
  await laptop.push(deleted);
  expect(await phone.pull()).toEqual([deleted]);
  expect(await device(bob).pull()).toEqual([deleted]);
});

test("a user never receives another user's docs", async () => {
  const [cat, dan] = [device(account("cat")), device(account("dan"))];
  expect(await (await fetch(base, { headers: dan.headers })).json()).toEqual({ docs: [], cursor: 0 });
  const [cats, dans] = [doc("profile", 2000, { of: "cat" }), doc("profile", 1000, { of: "dan" })];
  await cat.push(cats);
  await dan.push(dans);
  expect(await dan.pull()).toEqual([dans]);
  expect(await cat.pull()).toEqual([cats]);
});

test("both routes need a sign-in session and its user in X-User", async () => {
  const [eve, fay] = [account("eve"), account("fay")];
  const { cookie } = device(eve).headers;
  const body = JSON.stringify({ docs: [doc("profile", 1000)] });
  for (const headers of [
    {},
    { "x-user": eve },
    { "x-user": eve, cookie: "__Host-session=made-up" },
    { cookie },
    { cookie, "x-user": fay },
  ] as Record<string, string>[]) {
    expect([headers, (await fetch(base, { headers })).status]).toEqual([headers, 401]);
    expect([headers, (await fetch(base, { method: "POST", headers, body })).status]).toEqual([headers, 401]);
  }
  expect([stored(eve), stored(fay)]).toEqual([0, 0]);
});

test("a sign-in session that ends during the upload stores nothing", async () => {
  const gus = account("gus");
  const { headers } = device(gus);
  const prepare = db.prepare.bind(db);
  const { promise: checked, resolve } = Promise.withResolvers<void>();
  const spy = vi.spyOn(db, "prepare").mockImplementationOnce((sql) => {
    resolve();
    return prepare(sql);
  });
  const upload = request(base, { method: "POST", headers });
  const status = new Promise((done) => upload.on("response", (res) => done(res.resume().statusCode)));
  upload.write('{"docs":[');
  await checked;
  spy.mockRestore();
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(gus);
  upload.end(`${JSON.stringify(doc("profile", 1000))}]}`);
  expect(await status).toBe(401);
  expect(stored(gus)).toBe(0);
});

test("any kind and body, only the envelope", async () => {
  const phone = device(account("hal"));
  const future = doc("plan:1", 0, { "": [1.5, "two", { three: null }], nested: { deep: [] } });
  await phone.push({ ...future, unsent: true });
  expect(await phone.pull()).toEqual([future]);
});

test("one bad doc refuses the whole push", async () => {
  const ida = account("ida");
  const phone = device(ida);
  const good = doc("profile", 1000);
  for (const bad of [
    "profile",
    { ...good, id: "" },
    { ...good, kind: "" },
    { ...good, kind: undefined },
    { ...good, updatedAt: -1 },
    { ...good, updatedAt: 1.5 },
    { ...good, updatedAt: 2 ** 53 },
    { ...good, deleted: 0 },
    { ...good, body: [] },
    { ...good, body: null },
    { ...good, body: "{}" },
  ]) {
    expect([bad, (await phone.push(good, bad)).status]).toEqual([bad, 400]);
  }
  expect((await fetch(base, { method: "POST", headers: phone.headers, body: "{}" })).status).toBe(400);
  expect(stored(ida)).toBe(0);
});

test("other methods are 404 and store nothing", async () => {
  const lee = account("lee");
  const { headers } = device(lee);
  const body = JSON.stringify({ docs: [doc("profile", 1000)] });
  for (const method of ["PUT", "DELETE"]) {
    expect([method, (await fetch(base, { method, headers, body })).status]).toEqual([method, 404]);
  }
  expect(stored(lee)).toBe(0);
});

test("a cursor is a non-negative integer", async () => {
  const { headers } = device(account("jon"));
  for (const cursor of ["", "-1", "1.5", "1e3", "x", "9007199254740992"]) {
    expect([cursor, (await fetch(`${base}?cursor=${cursor}`, { headers })).status]).toEqual([cursor, 400]);
  }
});

test("a push holds 1 MB", async () => {
  const phone = device(account("kim"));
  const big = doc("session:1", 1000, { note: "x".repeat(1_000_000) });
  expect((await phone.push(big)).status).toBe(204);
  expect((await phone.push(doc("session:2", 1000, { note: "x".repeat(1_100_000) }))).status).toBe(413);
  expect(await phone.pull()).toEqual([big]);
});

test("seq rises when the server's clock steps back", async () => {
  const phone = device(account("leo"));
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
  await phone.push(doc("profile", 1000));
  await phone.pull();
  expect(phone.cursor).toBe(now + 60_000);

  clock.mockReturnValue(now);
  const late = doc("session:1", 1000);
  await phone.push(late);
  expect(await phone.pull()).toEqual([late]);
  expect(phone.cursor).toBe(now + 60_001);
  clock.mockRestore();
});
