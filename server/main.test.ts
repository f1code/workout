import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { openDb } from "./auth.ts";
import { createApp } from "./main.ts";

const dist = mkdtempSync(join(tmpdir(), "workout-dist-"));
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "index.html"), "<h1>Workout</h1>");
writeFileSync(join(dist, "assets/app-abc.js"), "console.log(1)");

const db = openDb(":memory:");
const server = createApp(dist, db, "https://workout.test");
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  rmSync(dist, { recursive: true });
});

test("health", async () => {
  const res = await fetch(`${base}/health`);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("ok");
});

test("index, revalidated on each load", async () => {
  const res = await fetch(`${base}/?source=pwa`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("no-cache");
  expect(await res.text()).toBe("<h1>Workout</h1>");
});

test("hashed asset, cached for good", async () => {
  const res = await fetch(`${base}/assets/app-abc.js`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(await res.text()).toBe("console.log(1)");
});

test("HEAD sends headers only", async () => {
  const res = await fetch(base, { method: "HEAD" });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-length")).toBe("16");
  expect(await res.text()).toBe("");
});

test("unknown path is 404", async () => {
  expect((await fetch(`${base}/nope`)).status).toBe(404);
});

test("other methods are 405", async () => {
  const res = await fetch(base, { method: "POST" });
  expect(res.status).toBe(405);
  expect(res.headers.get("allow")).toBe("GET, HEAD");
});

test("missing build fails at start", () => {
  expect(() => createApp(join(dist, "assets"), db, "https://workout.test")).toThrow("index.html is missing");
});
