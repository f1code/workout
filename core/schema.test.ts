import { describe, expect, test } from "vitest";
import { CycleFile, Session } from "./schema.ts";

const howTo = { setup: "Stand tall", steps: ["Brace", "Press"], cues: [], mistakes: [] };

const sample = {
  profile: {
    equipment: [
      { name: "dumbbells", note: "pairs", loads: [4, 6, 8] },
      { name: "mat", note: null, loads: [] },
    ],
    experience: "intermediate",
    age: 45,
    limitations: "",
  },
  library: [
    {
      id: "goblet-squat",
      name: "Goblet squat",
      pattern: "squat",
      measure: "weight_reps",
      perSide: false,
      equipment: ["dumbbells"],
      harderVariant: null,
      howTo,
      videoQuery: "goblet squat tutorial",
      videoUrl: null,
      favorite: true,
      ban: null,
    },
    {
      id: "side-plank",
      name: "Side plank",
      pattern: "anti-rotation",
      measure: "duration",
      perSide: true,
      equipment: ["mat"],
      harderVariant: null,
      howTo,
      videoQuery: "side plank tutorial",
      videoUrl: "https://example.com/side-plank",
      favorite: false,
      ban: { reason: "boring", date: "2026-12-25" },
    },
  ],
  cycle: {
    goal: "Windsurf camp",
    minutesPerWeek: 135,
    totalMinutes: 1620,
    phases: [
      { name: "base", slotWeights: { strength: 3, conditioning: 1 } },
      { name: "build", slotWeights: {} },
      { name: "peak", slotWeights: { power: 2.5 } },
    ],
    prescriptions: [
      {
        exerciseId: "goblet-squat",
        slot: "strength",
        focus: "goal",
        anchor: true,
        anchorByUser: false,
        priority: 5,
        phases: ["base", "build"],
        sets: 3,
        minSets: 2,
        reps: [8, 12],
        restSec: 90,
        source: "generated",
        replaces: null,
      },
      {
        exerciseId: "side-plank",
        slot: "core",
        focus: "health",
        anchor: false,
        anchorByUser: false,
        priority: 1,
        phases: ["peak"],
        sets: 2,
        minSets: 2,
        seconds: [30, 60],
        restSec: 0,
        source: "requested",
        replaces: "goblet-squat",
      },
    ],
  },
};

/** Sets the value at a dotted path, or deletes it when undefined. */
function sampleWith(changes: Record<string, unknown>) {
  const file: any = structuredClone(sample);
  for (const [path, value] of Object.entries(changes)) {
    const keys = path.split(".");
    const last = keys.pop()!;
    const parent = keys.reduce((node, key) => node[key], file);
    if (value === undefined) delete parent[last];
    else parent[last] = value;
  }
  return file;
}

test("accepts the sample cycle", () => {
  expect(CycleFile.parse(sample)).toEqual(sample);
});

test("a prescription holds a why of up to 200 characters, trimmed", () => {
  const file = CycleFile.parse(sampleWith({ "cycle.prescriptions.0.why": ` ${"x".repeat(200)} ` }));
  expect(file.cycle.prescriptions.map((p) => p.why)).toEqual(["x".repeat(200), undefined]);
});

const squat = "cycle.prescriptions.0";
const plank = "cycle.prescriptions.1";

describe("rejects", () => {
  test.each<[string, Record<string, unknown>, string, RegExp]>([
    ["unknown pattern", { "library.0.pattern": "jump" }, "library.0.pattern", /expected one of "squat"/],
    ["unknown slot", { [`${squat}.slot`]: "legs" }, `${squat}.slot`, /expected one of "warmup"/],
    ["priority 0", { [`${squat}.priority`]: 0 }, `${squat}.priority`, />=1/],
    ["priority 6", { [`${squat}.priority`]: 6 }, `${squat}.priority`, /<=5/],
    ["missing exercise", { [`${squat}.exerciseId`]: "deadlift" }, `${squat}.exerciseId`, /no exercise "deadlift"/],
    ["duplicate exercise id", { "library.1": sample.library[0], "cycle.prescriptions": [] }, "library.1.id", /duplicate/],
    ["second prescription", { [plank]: sample.cycle.prescriptions[0] }, `${plank}.exerciseId`, /duplicate prescription for "goblet-squat"/],
    ["second prescription beside a wrong type", { "cycle.totalMinutes": "x", [plank]: sample.cycle.prescriptions[0] }, `${plank}.exerciseId`, /duplicate prescription for "goblet-squat"/],
    ["both reps and seconds", { [`${squat}.seconds`]: [30, 60] }, `${squat}.reps`, /exactly one/],
    ["neither reps nor seconds", { [`${squat}.reps`]: undefined }, `${squat}.reps`, /exactly one/],
    ["seconds on a reps exercise", { [`${squat}.reps`]: undefined, [`${squat}.seconds`]: [30, 60] }, `${squat}.seconds`, /takes no seconds/],
    ["reps on a duration exercise", { [`${plank}.seconds`]: undefined, [`${plank}.reps`]: [8, 12] }, `${plank}.reps`, /takes no reps/],
    ["reps on a weight_duration exercise", { "library.1.measure": "weight_duration", [`${plank}.seconds`]: undefined, [`${plank}.reps`]: [8, 12] }, `${plank}.reps`, /takes no reps/],
    ["inverted range", { [`${squat}.reps`]: [12, 8] }, `${squat}.reps`, /low end exceeds/],
    ["minSets above sets", { [`${squat}.minSets`]: 4 }, `${squat}.minSets`, /exceeds sets/],
    ["wrong total", { "cycle.totalMinutes": 1600 }, "cycle.totalMinutes", /1620/],
    ["phases out of order", { "cycle.phases.0.name": "peak" }, "cycle.phases.0.name", /expected "base"/],
    ["descending loads", { "profile.equipment.0.loads": [6, 4] }, "profile.equipment.0.loads", /ascend/],
    ["equal loads", { "profile.equipment.0.loads": [4, 4] }, "profile.equipment.0.loads", /ascend/],
    ["duplicate equipment name", { "profile.equipment.1.name": "dumbbells" }, "profile.equipment.1.name", /duplicate equipment name "dumbbells"/],
    ["non-http video URL", { "library.0.videoUrl": "javascript:alert(1)" }, "library.0.videoUrl", /URL/],
    ["id not kebab-case", { "library.0.id": "Goblet Squat" }, "library.0.id", /kebab-case/],
    ["ban date with time", { "library.1.ban.date": "2026-12-25T10:00:00Z" }, "library.1.ban.date", /ISO date/],
    ["goal over 500 chars", { "cycle.goal": "x".repeat(501) }, "cycle.goal", /500/],
    ["prescription without phases", { [`${squat}.phases`]: [] }, `${squat}.phases`, />=1/],
    ["blank why", { [`${squat}.why`]: " " }, `${squat}.why`, />=1/],
    ["why over 200 chars", { [`${squat}.why`]: "x".repeat(201) }, `${squat}.why`, /200/],
    ["unknown field", { "cycle.weeks": 12 }, "cycle", /weeks/],
  ])("%s", (_name, changes, path, reason) => {
    const result = CycleFile.safeParse(sampleWith(changes));
    const issues = result.error?.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    expect(issues).toContainEqual({ path, message: expect.stringMatching(reason) });
  });
});

describe("session", () => {
  const before = {
    startedAt: 1,
    finishedAt: null,
    pick: { state: { cycleId: "cycle:1", cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 },
    exercises: [{ exerciseId: "plank", slot: "core", anchor: false, sets: 1, target: 30, restSec: 0, log: [null] }],
    removed: [],
    trainedMinutes: null,
  };

  test("one from before reshuffle and swaps stays valid, unchanged", () => {
    expect(Session.parse(before)).toEqual(before);
  });

  test("a skip is kept", () => {
    const after = { ...before, exercises: [{ ...before.exercises[0]!, skipped: true }] };
    expect(Session.parse(after)).toEqual(after);
  });

  test("reshuffle and swaps are kept", () => {
    const pick = { ...before.pick, shown: [["plank"], []], leftOut: ["plank"] };
    const after = { ...before, pick, swaps: [{ from: "side-plank", to: "plank" }] };
    expect(Session.parse(after)).toEqual(after);
  });
});
