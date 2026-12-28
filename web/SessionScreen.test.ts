import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import type { Exercise, Session } from "../core/schema.ts";
import { SessionScreen } from "./Session.tsx";
import type { Timer } from "./timer.ts";
import type { StoredDoc } from "./store.ts";
import { parse } from "./transfer.ts";

type Exercises = Session["exercises"];

const exercise = (exerciseId: string, log: Exercises[number]["log"], weightKg: number | null = null): Exercises[number] => ({
  exerciseId,
  slot: "strength",
  anchor: true,
  sets: log.length,
  target: 8,
  weightKg,
  restSec: 60,
  log,
});

const session = (exercises: Exercises, finishedAt: number | null = null): Session => ({
  startedAt: 1,
  finishedAt,
  pick: { state: { cycleId: "cycle:x", cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 },
  exercises,
  removed: [],
  trainedMinutes: finishedAt && 1,
});

type Over = { saveError?: string; finishing?: boolean; timer?: Timer };

function render(exercises: Exercises, before: Exercises = [], over: Over = {}, change = (body: Exercise) => body) {
  const parsed = parse(windsurfCamp);
  if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
  const last = { id: "session:last", kind: "session", body: session(before, 2) };
  const library = parsed.docs.map((doc) => (doc.kind === "exercise" ? { ...doc, body: change(doc.body) } : doc));
  const docs = [...library, last].map((doc) => ({ updatedAt: 1, deleted: false, unsent: true, ...doc }) as StoredDoc);
  const props = {
    docs,
    session: session(exercises),
    updatedAt: 1,
    timer: undefined,
    now: 65_001,
    soundOff: false,
    saveError: undefined,
    markError: undefined,
    finishing: false,
    onLog() {},
    onEdit() {},
    onMark() {},
    onTimer() {},
    onStop() {},
    onFinish() {},
    ...over,
  };
  // React splits adjacent texts with comments.
  return renderToStaticMarkup(createElement(SessionScreen, props)).replaceAll("<!-- -->", "");
}

test("a partly logged session opens its first exercise with open sets", () => {
  const html = render(
    [exercise("pull-up", [{ value: 5, weightKg: null }]), exercise("single-leg-rdl", [null, null], 14)],
    [exercise("single-leg-rdl", [{ value: 9, weightKg: 12.5 }])],
  );
  const [, collapsed, card] = html.match(/(<button class="row-toggle".*?<\/button>).*?(<li class="card">.*)/s)!;
  expect(collapsed).toContain("Pull-up");
  expect(collapsed).toContain("1 of 1 set logged");
  expect(card).toContain("Single-leg Romanian deadlift");
  expect(card).toContain("12.5 × 9");
  const values = [...card!.matchAll(/class="input"[^>]* value="([^"]*)"/g)].map((m) => m[1]);
  expect(values).toEqual(["14", "8", "14", "8"]);
  expect(card).toContain("2 sets of 8 reps at 14 kg, each side");
  expect(html).toMatch(/<button class="btn btn-primary"[^>]*>Finish</);
});

test("a session without logged sets cannot finish", () => {
  expect(render([exercise("pull-up", [null])])).toMatch(/<button[^>]* disabled=""[^>]*>Finish \(no sets logged\)</);
});

test("the open card shows its first three cues and opens the how-to, a collapsed row does neither", () => {
  const html = render([exercise("pull-up", [null]), exercise("single-leg-rdl", [null])], [], {}, (body) => ({
    ...body,
    howTo: { ...body.howTo, cues: ["a", "b", "c", "d"].map((cue) => `${body.id} ${cue}`) },
  }));
  const cues = [...html.matchAll(/<p class="cue">(.*?)<\/p>/g)].map((m) => m[1]);
  expect(cues).toEqual(["pull-up a, pull-up b, pull-up c"]);
  const buttons = [...html.matchAll(/(<h3[^>]*>)?<button[^>]*aria-haspopup="dialog"[^>]*>(.*?)<\/button>/g)];
  expect(buttons.map(([, h3, name]) => [!!h3, name])).toEqual([[true, "Pull-up"]]);
});

test("the open card names the harder variant only when suggested and in the library", () => {
  const line = (row: Partial<Exercises[number]>, change?: (body: Exercise) => Exercise) => {
    const html = render([{ ...exercise("scapular-pull-up", [null]), ...row }], [], {}, change);
    return html.match(/<p class="small">Ready for a harder variant: <button[^>]*aria-haspopup="dialog"[^>]*>(.*?)<\/button><\/p>/)?.[1];
  };
  expect(line({ suggestHarder: true })).toBe("Pull-up");
  expect(line({ suggestHarder: false })).toBeUndefined();
  expect(line({})).toBeUndefined();
  expect(line({ suggestHarder: true }, (body) => ({ ...body, harderVariant: null }))).toBeUndefined();
  expect(line({ suggestHarder: true }, (body) => ({ ...body, harderVariant: "gone" }))).toBeUndefined();
});

test("an exercise without cues shows no cue line", () => {
  const html = render([exercise("pull-up", [null])], [], {}, (body) => ({ ...body, howTo: { ...body.howTo, cues: [] } }));
  expect(html).not.toContain('class="cue"');
});

test.each([
  ["never done", [], 1],
  ["card done before", [exercise("pull-up", [{ value: 5, weightKg: null }])], 1],
  ["row done before", [exercise("single-leg-rdl", [{ value: 9, weightKg: 12.5 }])], 0],
  ["planned before, no set logged", [exercise("single-leg-rdl", [null])], 1],
])("first time badge: %s", (_, before, badges) => {
  const html = render([exercise("pull-up", [null]), exercise("single-leg-rdl", [null])], before);
  expect(html.match(/First time/g) ?? []).toHaveLength(badges);
  const card = html.match(/<li class="card">.*?<div class="set-row/s)![0];
  expect(card).not.toContain("First time");
});

test("a finishing session locks its list; a save error shows above the clock", () => {
  const sets = [exercise("pull-up", [{ value: 5, weightKg: null }, null])];
  expect(render(sets)).not.toContain("inert");
  expect(render(sets, [], { finishing: true })).toContain('<div class="contents" inert="">');
  expect(render(sets, [], { saveError: "disk full" })).toMatch(/role="alert">Could not save.*disk full.*1:05/);
});

const stretch = [exercise("hip-flexor-stretch", [{ value: 30, weightKg: null }, null, null])];

test("a duration card starts its first open set, unless a countdown runs", () => {
  expect(render(stretch)).toContain(">Start set 2<");
  expect(render(stretch, [], { timer: { kind: "rest", endsAt: 70_000 } })).toContain(">Start set 2<");
  expect(render([exercise("pull-up", [null])])).not.toContain("Start set");

  const work = { kind: "work", exerciseId: "hip-flexor-stretch", index: 1, seconds: 30, weightKg: null, side: 2, startsAt: 60_001 } as const;
  const html = render(stretch, [], { timer: work });
  expect(html).not.toContain("Start set");
  expect(html).toContain("Set 2, right side");
  expect(html).toMatch(/role="timer" aria-labelledby="timer-label" tabindex="-1">0:25</);
});

test("only per-side timed sets have two checks; other per-side exercises say what one check covers", () => {
  const read = (id: string) => {
    const html = render([exercise(id, [null])]);
    return {
      checks: [...html.matchAll(/type="checkbox"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]),
      heads: /<span>L<\/span><span>R<\/span>/.test(html),
      hint: html.includes("One set = left and right. Check after both."),
    };
  };
  const one = ["Set 1 logged"];
  const two = { checks: ["Set 1 left", "Set 1 right"], heads: true, hint: false };
  expect(read("suitcase-carry")).toEqual(two);
  expect(read("hip-flexor-stretch")).toEqual(two);
  expect(read("single-leg-rdl")).toEqual({ checks: one, heads: false, hint: true });
  expect(read("open-book")).toEqual({ checks: one, heads: false, hint: true });
  expect(read("pull-up")).toEqual({ checks: one, heads: false, hint: false });
  expect(read("plank")).toEqual({ checks: one, heads: false, hint: false });
});

test("a carry has weight and seconds, the last value below them; a set from before weights shows its seconds", () => {
  const before = [{ value: 40, weightKg: 12.5 }, { value: 30, weightKg: null }];
  const html = render([exercise("suitcase-carry", [null, null, null])], [exercise("suitcase-carry", before)]);
  expect(html).toContain('<span>#</span><span>kg</span><span>Sec</span><span>L</span><span>R</span>');
  expect([...html.matchAll(/set-last">(.*?)<\/span>/g)].map((m) => m[1])).toEqual(["Last 12.5 kg × 40 s", "Last 30 s", "Last –"]);
  const values = [...html.matchAll(/class="input"[^>]* value="([^"]*)"/g)].map((m) => m[1]);
  expect(values.slice(0, 2)).toEqual(["", "8"]);
});

test("a weighted hold, not per side, has weight, seconds and one check", () => {
  const before = [exercise("suitcase-carry", [{ value: 40, weightKg: 12.5 }])];
  const html = render([exercise("suitcase-carry", [null])], before, {}, (body) => ({ ...body, perSide: false }));
  expect(html).toContain("<span>#</span><span>kg</span><span>Sec</span></div>");
  expect([...html.matchAll(/type="checkbox"[^>]*aria-label="([^"]*)"/g)].map((m) => m[1])).toEqual(["Set 1 logged"]);
  expect(html).not.toContain("One set = left and right");
  expect(html).toContain('set-last">Last 12.5 kg × 40 s<');
});

test("the rest bar counts down, with buttons to shift and skip", () => {
  const html = render(stretch, [], { timer: { kind: "rest", endsAt: 155_001 } });
  expect(html).toMatch(/<p id="timer-label">Rest<\/p><p class="num" role="timer" aria-labelledby="timer-label" tabindex="-1">1:30</);
  const buttons = html.slice(html.indexOf('role="timer"')).matchAll(/<button[^>]*>([^<]*)</g);
  expect([...buttons].map((m) => m[1])).toEqual(["−15 s", "+15 s", "Skip"]);
});

test("a skipped row keeps its place, tells its logged sets and offers Add back only", () => {
  const skipped = { ...exercise("pull-up", [{ value: 5, weightKg: null }, null, null]), skipped: true as const };
  const html = render([skipped, exercise("single-leg-rdl", [null])]);
  expect(html).toMatch(/<del class="row-name">Pull-up<\/del><span[^>]*>Skipped, 1 of 3 sets logged</);
  expect(html).toMatch(/<button[^>]*aria-label="Add back Pull-up"[^>]*>Add back</);
  expect(html.match(/<li class="card">.*/s)![0]).toContain("Single-leg Romanian deadlift");
  expect(render([{ ...skipped, log: [null] }])).toMatch(/>Skipped</);
  expect(render([{ ...skipped, log: [null] }])).toContain("No sets left");
});
