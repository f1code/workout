import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { CycleFile, type Exercise } from "../core/schema.ts";
import { HowToSheet, VideoLink } from "./HowTo.tsx";

const [exercise] = CycleFile.parse(windsurfCamp).library as [Exercise];

const texts = (howTo: Exercise["howTo"], why?: string) => {
  const html = renderToStaticMarkup(createElement(HowToSheet, { exercise: { ...exercise, howTo }, why, onClose() {} }));
  return [...html.matchAll(/<(?:h3|p|li)>(.*?)<\//g)].map((m) => m[1]);
};

test("the sheet shows its sections in order", () => {
  const howTo = { setup: "Stand", steps: ["Step"], cues: ["Cue"], mistakes: ["Mistake"] };
  expect(texts(howTo, "Lats")).toEqual(["Why", "Lats", "Setup", "Stand", "Steps", "Step", "Cues", "Cue", "Mistakes", "Mistake"]);
});

test("the sheet omits empty sections", () => {
  expect(texts({ setup: " ", steps: [], cues: ["Cue"], mistakes: [] })).toEqual(["Cues", "Cue"]);
});

const video = (videoQuery: string, videoUrl: string | null, online = true) =>
  renderToStaticMarkup(createElement(VideoLink, { exercise: { name: "Pull-up", videoQuery, videoUrl }, online }));

test.each([
  ["a pinned URL wins", "query", "https://example.com/v", "https://example.com/v"],
  ["a query is encoded", " row & hold ", null, "https://www.youtube.com/results?search_query=row%20%26%20hold"],
  ["a blank query uses the name", " ", null, "https://www.youtube.com/results?search_query=Pull-up"],
])("%s", (_, query, url, href) => {
  expect(video(query, url)).toContain(`href="${href}"`);
});

test("offline, the video link is disabled and says why", () => {
  const html = video("query", "https://example.com/v", false);
  expect(html).toContain('aria-disabled="true"');
  expect(html).toContain("Watch video (offline)");
  expect(html).not.toContain("href");
});
