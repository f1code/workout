import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { CycleFile } from "../core/schema.ts";
import { Position } from "./App.tsx";

const { cycle } = CycleFile.parse(windsurfCamp);

test.each([
  [0, "0 h of 27 h, Base", ["0%", "0%", "0%"]],
  [605, "10 h 05 of 27 h, Build", ["100%", "12%", "0%"]],
  [1700, "28 h 20 of 27 h, Peak", ["100%", "100%", "100%"]],
])("cycle position at %i min", (position, text, widths) => {
  const html = renderToStaticMarkup(createElement(Position, { cycle, position }));
  expect(html).toContain(`aria-valuetext="${text}"`);
  expect([...html.matchAll(/width:(\d+)[.\d]*%/g)].map((m) => `${m[1]}%`)).toEqual(widths);
});
