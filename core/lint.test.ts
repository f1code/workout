import { describe, expect, test } from "vitest";
import { estimateSeconds } from "./estimate.ts";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import { lint } from "./lint.ts";
import { CycleFile, type Exercise, PHASES } from "./schema.ts";

const fixture = CycleFile.parse(windsurfCamp);
const { library, cycle } = fixture;

const ex = (file: CycleFile, id: string) => file.library.find((e) => e.id === id)!;
const rx = (file: CycleFile, id: string) => file.cycle.prescriptions.find((p) => p.exerciseId === id)!;
const rotating = (file: CycleFile) =>
  file.cycle.prescriptions.filter((p) => !p.anchor && p.slot !== "warmup" && p.slot !== "cooldown");

type Break = (file: CycleFile) => void;

/** Findings as "rule item" lines. Reparsing proves the schema alone lets the variant through. */
function lintBroken(change: Break, before?: Exercise[]) {
  const file = structuredClone(fixture);
  change(file);
  return lint(CycleFile.parse(file), before).map((f) => `${f.rule} ${f.item}`);
}

function addExercise(file: CycleFile, changes: Partial<Exercise>) {
  file.library.push({ ...structuredClone(library[0]!), id: "new-one", name: "New one", ...changes });
}

describe("windsurf camp fixture", () => {
  test("passes lint", () => {
    expect(lint(fixture)).toEqual([]);
    expect(lint(fixture, library)).toEqual([]);
  });

  test("has the PRD's counts (P4, P10)", () => {
    expect(cycle.prescriptions).toHaveLength(30);
    expect(library).toHaveLength(30);
    expect(rotating(fixture)).toHaveLength(15);
    for (const phase of PHASES) {
      expect(cycle.prescriptions.filter((p) => p.anchor && p.phases.includes(phase))).toHaveLength(5);
    }
    expect(cycle.totalMinutes).toBe(1620);
  });

  test("fills in every how-to section", () => {
    for (const { howTo } of library) {
      expect(howTo.setup).not.toBe("");
      expect(howTo.cues).not.toEqual([]);
      expect(howTo.mistakes).not.toEqual([]);
    }
  });
});

describe("reports", () => {
  test.each<[string, Break, string[]]>([
    ["slot missing from a phase", (f) => { rx(f, "dumbbell-swing").phases = ["build", "peak"]; }, ["coverage base/power"]],
    ["pattern covered by a warmup alone", (f) => { rx(f, "band-woodchop").phases = ["build", "peak"]; }, ["coverage base/rotation"]],
    ["too few anchors", (f) => { rx(f, "pull-up").anchor = rx(f, "single-leg-rdl").anchor = false; }, ["anchors base", "anchors build", "anchors peak"]],
    ["too many anchors", (f) => { rx(f, "one-arm-row").anchor = rx(f, "steady-elliptical").anchor = true; }, ["anchors base", "anchors build"]],
    ["warmup anchor, which does not count", (f) => {
      rx(f, "pull-up").anchor = rx(f, "single-leg-rdl").anchor = false;
      rx(f, "inchworm").anchor = true;
    }, ["anchors base", "anchors build", "anchors peak"]],
    ["no health anchor", (f) => { rx(f, "goblet-squat").focus = rx(f, "push-up").focus = "goal"; }, ["anchors base", "anchors build", "anchors peak"]],
    ["reps over 30", (f) => { rx(f, "push-up").reps = [10, 31]; }, ["durations push-up"]],
    ["seconds under 10", (f) => { rx(f, "plank").seconds = [9, 60]; }, ["durations plank"]],
    ["seconds over 120 outside conditioning", (f) => { rx(f, "plank").seconds = [30, 121]; }, ["durations plank"]],
    ["seconds over 1200 in conditioning", (f) => { rx(f, "steady-elliptical").seconds = [600, 1201]; }, ["durations steady-elliptical"]],
    ["rest over 300 s", (f) => { rx(f, "pull-up").restSec = 301; }, ["durations pull-up"]],
    ["warmup over 3 min", (f) => { rx(f, "prying-squat").minSets = 2; rx(f, "prying-squat").seconds = [20, 60]; }, ["durations prying-squat"]],
    ["cooldown over 2 min", (f) => { rx(f, "childs-pose-reach").seconds = [45, 76]; }, ["durations childs-pose-reach"]],
    ["exercise over 25 min", (f) => { rx(f, "elliptical-intervals").sets = 13; }, ["durations elliptical-intervals"]],
    ["two distinct priorities", (f) => { rotating(f).forEach((p, i) => { p.priority = i < 7 ? 2 : 3; }); }, ["priorities rotating", "priorities priority 3"]],
    ["priority held by more than half", (f) => { rotating(f).forEach((p, i) => { p.priority = i < 8 ? 3 : i < 12 ? 4 : 5; }); }, ["priorities priority 3"]],
    ["unknown harderVariant", (f) => { ex(f, "plank").harderVariant = "ab-wheel"; }, ["harder-variant plank"]],
    ["unknown replaces", (f) => { rx(f, "plank").replaces = "ab-wheel"; }, ["replaces plank"]],
    ["equipment outside the profile", (f) => { ex(f, "plank").equipment = ["rings"]; }, ["equipment plank"]],
    ["weight_reps without loads", (f) => { ex(f, "goblet-squat").equipment = ["mat"]; }, ["loads goblet-squat"]],
    ["weight_reps with two load lists", (f) => { ex(f, "goblet-squat").equipment = ["single dumbbell", "bands"]; }, ["loads goblet-squat"]],
    ["weight_duration without loads", (f) => { ex(f, "suitcase-carry").equipment = ["mat"]; }, ["loads suitcase-carry"]],
    ["weight_duration with two load lists", (f) => { ex(f, "suitcase-carry").equipment = ["single dumbbell", "bands"]; }, ["loads suitcase-carry"]],
    ["one how-to step", (f) => { ex(f, "plank").howTo.steps.length = 1; }, ["how-to plank"]],
    ["blank videoQuery", (f) => { ex(f, "plank").videoQuery = " "; }, ["video-query plank"]],
  ])("%s", (_name, change, expected) => {
    expect(lintBroken(change)).toEqual(expected);
  });

  test("every finding, not the first alone", () => {
    const change: Break = (f) => {
      rx(f, "pull-up").restSec = 301;
      ex(f, "plank").videoQuery = "";
    };
    expect(lintBroken(change)).toEqual(["durations pull-up", "video-query plank"]);
  });
});

describe("with the library from before", () => {
  test.each<[string, Break, string[]]>([
    ["URL on a new exercise", (f) => addExercise(f, { videoUrl: "https://example.com/v" }), ["video-url new-one"]],
    ["name of a library exercise", (f) => addExercise(f, { name: "Pull up!" }), ["duplicate-name new-one"]],
    ["two new exercises sharing a name", (f) => { addExercise(f, {}); addExercise(f, { id: "new-two" }); }, ["duplicate-name new-one", "duplicate-name new-two"]],
    ["new unprescribed exercise with equipment outside the profile", (f) => addExercise(f, { equipment: ["rings"] }), ["equipment new-one"]],
    ["new unprescribed weight_reps exercise without loads", (f) => addExercise(f, { measure: "weight_reps", equipment: ["mat"] }), ["loads new-one"]],
    ["new exercise with a thin how-to", (f) => addExercise(f, { howTo: { ...library[0]!.howTo, steps: ["Pull"] } }), ["how-to new-one"]],
    ["changed library exercise", (f) => { ex(f, "plank").howTo.cues.push("Smile"); }, ["library-changed plank"]],
    ["missing library exercise", (f) => {
      f.library = f.library.filter((e) => e.id !== "open-book");
      f.cycle.prescriptions = f.cycle.prescriptions.filter((p) => p.exerciseId !== "open-book");
    }, ["library-changed open-book"]],
  ])("reports %s", (_name, change, expected) => {
    expect(lintBroken(change, library)).toEqual(expected);
  });

  test.each<[string, Break, string[]]>([
    ["banned exercise still prescribed", (f) => { ex(f, "plank").ban = { reason: "hurts", date: "2026-12-25" }; }, ["banned plank"]],
    ["one how-to step, accepted", (f) => { ex(f, "plank").howTo.steps.length = 1; }, []],
    ["unprescribed exercise for equipment since sold, accepted", (f) => addExercise(f, { equipment: ["rings"] }), []],
  ])("already there: %s", (_name, change, expected) => {
    const old = structuredClone(fixture);
    change(old);
    expect(lintBroken(change, old.library)).toEqual(expected);
  });

  test("ignores key order", () => {
    const reversed = library.map((e) => Object.fromEntries(Object.entries(e).reverse()) as Exercise);
    expect(lint(fixture, reversed)).toEqual([]);
  });
});

describe("accepts", () => {
  test.each<[string, Break]>([
    ["pinned video and ban in an app export", (f) => {
      ex(f, "plank").videoUrl = "https://example.com/v";
      ex(f, "plank").ban = { reason: null, date: "2026-12-25" };
    }],
    ["unprescribed exercise for equipment since sold", (f) => addExercise(f, { equipment: ["rings"] })],
  ])("%s", (_name, change) => {
    expect(lintBroken(change)).toEqual([]);
  });
});

test("estimates sets × (work + rest) + 45 s", () => {
  const rest = { restSec: 60 };
  expect(estimateSeconds({ measure: "weight_reps", perSide: true }, rest, 3, 12)).toBe(441);
  expect(estimateSeconds({ measure: "duration", perSide: false }, rest, 2, 40)).toBe(245);
});
