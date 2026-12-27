import { expect, test } from "vitest";
import { cyclePosition, estimateSeconds, trainedMinutes } from "./estimate.ts";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import { CycleFile } from "./schema.ts";

const fixture = CycleFile.parse(windsurfCamp);

test("estimate counts 3 s per rep, seconds as they are, both sides, rest and setup", () => {
  expect(estimateSeconds({ measure: "reps", perSide: false }, { restSec: 60 }, 3, 10)).toBe(3 * (30 + 60) + 45);
  expect(estimateSeconds({ measure: "weight_duration", perSide: true }, { restSec: 0 }, 2, 20)).toBe(2 * 40 + 45);
  expect(estimateSeconds({ measure: "duration", perSide: true }, { restSec: 0 }, 2, 20)).toBe(2 * 40 + 45);
});

test("trained minutes count actual reps and seconds of logged sets only", () => {
  const logged = [
    { exerciseId: "pull-up", restSec: 120, sets: [8, 5] },
    { exerciseId: "suitcase-carry", restSec: 45, sets: [30, 40, 50] },
    { exerciseId: "push-up", restSec: 90, sets: [] },
  ];
  const pullUp = 13 * 3 + 2 * 120 + 45;
  const carry = 120 * 2 + 3 * 45 + 45;
  expect(trainedMinutes(logged, fixture.library)).toBeCloseTo((pullUp + carry) / 60);
  expect(trainedMinutes([], fixture.library)).toBe(0);
});

test("cycle position adds jump credit to trained minutes", () => {
  expect(cyclePosition([30, 45.5], 100)).toBe(175.5);
  expect(cyclePosition([], 0)).toBe(0);
});
