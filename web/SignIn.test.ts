import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { explain } from "./account.ts";
import { Gate } from "./SignIn.tsx";

afterEach(() => vi.unstubAllGlobals());

function firstScreen(pathname: string, user: string | null) {
  vi.stubGlobal("location", { pathname });
  vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "user" ? user : null) });
  return renderToStaticMarkup(createElement(Gate, { db: {} as IDBDatabase, initialDocs: [] }));
}

test("the gate opens on sign-in, on the app for a stored user, on enrollment for its link", () => {
  const signIn = firstScreen("/", null);
  expect(signIn).toContain("Sign in with your passkey.");
  expect(signIn).not.toContain("<input");
  expect(firstScreen("/", "ann")).toContain("Getting your data");
  expect(firstScreen("/enroll", "ann")).toContain("Create passkey");
});

test("errors name the cause and the fix", () => {
  const said = (error: unknown) => explain(error, "sign in", "No passkey was used.");
  expect(said(new TypeError("Failed to fetch"))).toBe("No connection. Connect to the internet and try again.");
  expect(said(new DOMException("cancelled", "NotAllowedError"))).toBe("No passkey was used.");
  expect(said(Object.assign(new Error(), { status: 401 }))).toContain("Ask for a new enrollment link.");
  expect(said(Object.assign(new Error(), { status: 410 }))).toContain("Ask for a new link.");
  expect(said(new Error("server answered 500"))).toBe("Could not sign in. Try again. (server answered 500)");
});
