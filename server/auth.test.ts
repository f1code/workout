import { execFileSync } from "node:child_process";
import { generateKeyPairSync, hash, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { enrollmentLink, openDb, transaction } from "./auth.ts";
import { createApp } from "./main.ts";

const ORIGIN = "https://workout.test";
const YEAR_MS = 365 * 86_400_000;
const [UP, UV, AT] = [0x01, 0x04, 0x40];

const dist = mkdtempSync(join(tmpdir(), "workout-dist-"));
writeFileSync(join(dist, "index.html"), "<h1>Workout</h1>");
const db = openDb(":memory:");
const server = createApp(dist, db, ORIGIN);
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  rmSync(dist, { recursive: true });
});

type Options = { challenge: string };
type Ceremony = { origin?: string; flags?: number };

/** A passkey manager in software: a P-256 key that answers both ceremonies as a browser would. */
function passkey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const id = randomBytes(16);
  const coseKey = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(x!, "base64url")],
      [-3, Buffer.from(y!, "base64url")],
    ]),
  );
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
  const clientData = (type: string, challenge: string, origin: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  // Counter 0, as synced passkeys report.
  const authData = (flags: number, ...rest: Uint8Array[]) =>
    Buffer.concat([hash("sha256", "workout.test", "buffer"), Buffer.from([flags, 0, 0, 0, 0]), ...rest]);
  const credential = { id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {} };

  return {
    register({ challenge }: Options, { origin = ORIGIN, flags = UP | UV }: Ceremony = {}) {
      const attested = authData(flags | AT, Buffer.alloc(16), Buffer.from([0, id.length]), id, coseKey);
      const attestation = new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", attested],
      ]);
      return {
        ...credential,
        response: {
          clientDataJSON: b64(clientData("webauthn.create", challenge, origin)),
          attestationObject: b64(isoCBOR.encode(attestation as Parameters<typeof isoCBOR.encode>[0])),
        },
      };
    },
    assert({ challenge }: Options, { origin = ORIGIN, flags = UP | UV }: Ceremony = {}) {
      const clientDataJSON = clientData("webauthn.get", challenge, origin);
      const authenticatorData = authData(flags);
      const signed = Buffer.concat([authenticatorData, hash("sha256", clientDataJSON, "buffer")]);
      return {
        ...credential,
        response: {
          clientDataJSON: b64(clientDataJSON),
          authenticatorData: b64(authenticatorData),
          signature: b64(sign("sha256", signed, privateKey)),
        },
      };
    },
  };
}

const post = (path: string, body: unknown = {}) => fetch(base + path, { method: "POST", body: JSON.stringify(body) });
const tokenOf = (name: string) => enrollmentLink(db, ORIGIN, name).link.split("#")[1]!;
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
const session = (cookie: string, method = "GET") => fetch(`${base}/api/session`, { method, headers: { cookie } });
const refusals: string[] = [];
vi.spyOn(console, "warn").mockImplementation((message) => void refusals.push(message));
const count = (table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n;

async function enroll(token: string, key = passkey(), ceremony?: Ceremony) {
  const options = await post("/api/enroll/options", { token });
  if (!options.ok) return { key, res: options };
  const res = await post("/api/enroll", { token, response: key.register(await options.json(), ceremony) });
  return { key, res };
}

const signInOptions = async () => (await post("/api/sign-in/options")).json();

async function signIn(key: ReturnType<typeof passkey>, ceremony?: Ceremony) {
  return post("/api/sign-in", key.assert(await signInOptions(), ceremony));
}

test("the script's link enrolls a discoverable passkey and signs in", async () => {
  const first = enrollmentLink(db, ORIGIN, "ann");
  expect(first.created).toBe(true);
  expect(first.link).toMatch(/^https:\/\/workout\.test\/enroll#[\w-]{43}$/);
  const token = first.link.split("#")[1]!;

  const options = await (await post("/api/enroll/options", { token })).json();
  expect(options).toMatchObject({
    rp: { id: "workout.test" },
    user: { name: "ann" },
    attestation: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    excludeCredentials: [],
  });
  expect(options.authenticatorSelection.authenticatorAttachment).toBeUndefined();
  // Opening the link used nothing up.
  const { key, res } = await enroll(token);
  expect(res.status).toBe(200);
  const { user } = await res.json();
  expect(Buffer.from(options.user.id, "base64url").toString()).toBe(user);
  expect(res.headers.get("set-cookie")).toMatch(
    /^__Host-session=[\w-]{43}; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=31536000$/,
  );
  expect((await session(cookieOf(res))).status).toBe(200);

  const requestOptions = await signInOptions();
  expect(requestOptions).toMatchObject({ rpId: "workout.test", userVerification: "preferred" });
  expect(requestOptions.allowCredentials).toBeUndefined();
  const signedIn = await signIn(key);
  expect(signedIn.status).toBe(200);
  expect(await signedIn.json()).toEqual({ user });
  expect(await (await session(cookieOf(signedIn))).json()).toEqual({ user });
});

test("a used, expired or replaced link registers nothing", async () => {
  const used = tokenOf("bob");
  expect((await enroll(used)).res.status).toBe(200);
  const passkeys = count("passkeys");
  expect((await enroll(used)).res.status).toBe(410);

  const replaced = tokenOf("bob");
  const live = tokenOf("bob");
  expect((await enroll(replaced)).res.status).toBe(410);

  db.exec("UPDATE enrollments SET expires_at = 0");
  expect((await enroll(live)).res.status).toBe(410);
  expect((await post("/api/enroll", { token: live, response: {} })).status).toBe(410);
  expect((await post("/api/enroll/options", {})).status).toBe(410);
  expect(count("passkeys")).toBe(passkeys);
});

test("a second enrollment replaces the passkey and ends the account's sessions", async () => {
  const old = await enroll(tokenOf("cat"));
  const other = await enroll(tokenOf("dan"));
  const fresh = await enroll(tokenOf("cat"));
  expect(enrollmentLink(db, ORIGIN, "cat").created).toBe(false);
  expect((await fresh.res.json()).user).toBe((await old.res.json()).user);

  expect((await session(cookieOf(old.res))).status).toBe(401);
  expect((await signIn(old.key)).status).toBe(401);
  expect((await signIn(fresh.key)).status).toBe(200);
  expect((await session(cookieOf(other.res))).status).toBe(200);
});

/** Runs `change` once, while the server verifies the next passkey response. */
function duringVerification(change: () => void) {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  return vi.spyOn(crypto.subtle, "digest").mockImplementationOnce((...args) => {
    change();
    return digest(...args);
  });
}

test("a passkey replaced during its verification opens no session", async () => {
  const { key } = await enroll(tokenOf("jon"));
  const sessions = count("sessions");
  const { id } = key.assert({ challenge: "" });
  const spy = duringVerification(() => db.prepare("DELETE FROM passkeys WHERE id = ?").run(id));
  expect((await signIn(key)).status).toBe(401);
  expect(spy).toHaveBeenCalled();
  spy.mockRestore();
  expect(count("sessions")).toBe(sessions);
});

test("a link used during the verification registers nothing", async () => {
  const token = tokenOf("kim");
  const [passkeys, sessions] = [count("passkeys"), count("sessions")];
  const spy = duringVerification(() => db.exec("DELETE FROM enrollments"));
  expect((await enroll(token)).res.status).toBe(410);
  expect(spy).toHaveBeenCalled();
  spy.mockRestore();
  expect([count("passkeys"), count("sessions")]).toEqual([passkeys, sessions]);
});

test("a challenge works once, and only from this origin", async () => {
  const { key } = await enroll(tokenOf("eve"));
  const options = await signInOptions();
  expect((await post("/api/sign-in", key.assert(options))).status).toBe(200);
  expect((await post("/api/sign-in", key.assert(options))).status).toBe(400);
  expect((await post("/api/sign-in", key.assert({ challenge: "bWFkZS11cA" }))).status).toBe(400);
  expect((await signIn(key, { origin: "https://workout.example" })).status).toBe(400);
  expect((await enroll(tokenOf("eve"), passkey(), { origin: "https://workout.example" })).res.status).toBe(400);
  expect((await signIn(key)).status).toBe(200);

  const stranger = passkey();
  const { id } = key.assert(options);
  const forged = { ...stranger.assert(await signInOptions()), id, rawId: id };
  const refused = refusals.length;
  expect((await post("/api/sign-in", forged)).status).toBe(400);
  // Nothing malformed, so nothing thrown: the signature itself failed.
  expect(refusals).toHaveLength(refused);
  expect(refusals.at(-1)).toContain("Unexpected response origin");
});

test("a challenge expires after five minutes", async () => {
  const { key } = await enroll(tokenOf("ida"));
  const [early, late] = [await signInOptions(), await signInOptions()];
  const issued = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(issued + 4 * 60_000);
  expect((await post("/api/sign-in", key.assert(early))).status).toBe(200);
  clock.mockReturnValue(issued + 5 * 60_000 + 1000);
  expect((await post("/api/sign-in", key.assert(late))).status).toBe(400);
  clock.mockRestore();
});

test("the script creates, finds and lists accounts", () => {
  const env = { ...process.env, DB: join(dist, "accounts.db"), ORIGIN };
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "enroll.ts"), ...args], { env, encoding: "utf8" });
  expect(run("Mary", "Ann")).toMatch(/^Created account "Mary Ann"\.\nhttps:\/\/workout\.test\/enroll#[\w-]{43}\n/);
  expect(run("Mary Ann")).toMatch(/^Found account "Mary Ann"\./);
  expect(run()).toMatch(/'Mary Ann' │ '\d{4}-\d\d-\d\d' │ 'no' +│ 'never'/);
});

test("a passkey manager without user verification works", async () => {
  const { key, res } = await enroll(tokenOf("fay"), passkey(), { flags: UP });
  expect(res.status).toBe(200);
  expect((await signIn(key, { flags: UP })).status).toBe(200);
});

test("without a session, /api answers only sign-in and enrollment", async () => {
  for (const [method, path] of [
    ["GET", "/api/session"],
    ["DELETE", "/api/session"],
    ["GET", "/api/docs"],
    ["POST", "/api/anything"],
  ]) {
    const res = await fetch(base + path, { method, headers: { cookie: "__Host-session=made-up" } });
    expect([method, path, res.status]).toEqual([method, path, 401]);
    expect(res.headers.get("cache-control")).toBe("no-store");
  }
  const { res } = await enroll(tokenOf("gus"));
  expect((await fetch(`${base}/api/anything`, { headers: { cookie: cookieOf(res) } })).status).toBe(404);
});

test("the session check renews the session, sign out ends it", async () => {
  const { res } = await enroll(tokenOf("hal"));
  const cookie = cookieOf(res);
  const { user } = await res.json();
  db.exec("UPDATE sessions SET expires_at = expires_at - 1000000");
  db.exec("UPDATE users SET last_used_at = 0");
  const before = Date.now();

  const checked = await session(cookie);
  expect(checked.headers.get("set-cookie")).toBe(`${cookie}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`);
  const renewed = db.prepare("SELECT expires_at FROM sessions WHERE user_id = ?").all(user);
  expect(renewed).toHaveLength(1);
  expect(renewed[0]!.expires_at).toBeGreaterThanOrEqual(before + YEAR_MS);
  expect(db.prepare("SELECT last_used_at FROM users WHERE id = ?").get(user)!.last_used_at).toBeGreaterThanOrEqual(before);

  db.exec("UPDATE sessions SET expires_at = 0");
  expect((await session(cookie)).status).toBe(401);

  const again = cookieOf((await enroll(tokenOf("hal"))).res);
  const out = await session(again, "DELETE");
  expect(out.status).toBe(204);
  expect(out.headers.get("set-cookie")).toMatch(/^__Host-session=; .*Max-Age=0$/);
  expect((await session(again)).status).toBe(401);
});

test("a bad or oversized body is refused", async () => {
  const send = (body: string) => fetch(`${base}/api/sign-in`, { method: "POST", body });
  expect((await send("{")).status).toBe(400);
  expect((await send("[]")).status).toBe(400);
  expect((await send(JSON.stringify({ id: "x".repeat(70_000) }))).status).toBe(413);
  expect((await send("{}")).status).toBe(401);
});

test("/enroll serves the app", async () => {
  expect(await (await fetch(`${base}/enroll`)).text()).toBe("<h1>Workout</h1>");
});

test("a failed transaction leaves nothing behind and reports the first error", () => {
  const own = openDb(":memory:");
  const add = (name: string) => enrollmentLink(own, ORIGIN, name);
  const users = () => own.prepare("SELECT name FROM users").all().map(({ name }) => name);

  const failure = new Error("run failed");
  expect(() =>
    transaction(own, () => {
      add("Ann");
      throw failure;
    }),
  ).toThrow(failure);
  expect(own.isTransaction).toBe(false);
  expect(users()).toEqual([]);

  // A full database: SQLite raises the limit to the current size, and rolls back by itself.
  own.exec("PRAGMA max_page_count = 1");
  expect(() => transaction(own, () => add("B".repeat(10_000)))).toThrow("database or disk is full");
  expect(users()).toEqual([]);

  own.exec("PRAGMA max_page_count = 1000");
  transaction(own, () => add("Cleo"));
  expect(users()).toEqual(["Cleo"]);
});
