import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { Setup } from "./Setup.tsx";
import { liveCycle } from "./session.ts";
import type { StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

test("each picked exercise has a how-to button with its name and dose", () => {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  const docs = parsed.docs.map((doc) => ({ updatedAt: 1, deleted: false, unsent: true, ...doc }) as StoredDoc);
  const html = renderToStaticMarkup(createElement(Setup, { docs, cycle: liveCycle(docs)!, saveError: undefined, async onStart() {} }));

  const removable = [...html.matchAll(/aria-label="Remove (.*?)"/g)].map((m) => m[1]);
  const buttons = [...html.matchAll(/<button[^>]*aria-haspopup="dialog"[^>]*><span[^>]*>(.*?)<\/span><span[^>]*>(.*?)<\/span>/g)];
  expect(removable).not.toHaveLength(0);
  expect(buttons.map((m) => m[1])).toEqual(removable);
  for (const [, , dose] of buttons) expect(dose).toMatch(/^\d+ sets? of \d+ /);
});
