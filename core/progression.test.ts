import { describe, expect, test } from "vitest";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import { type LoggedSession, nextTarget, type ProgressionInput } from "./progression.ts";
import { CycleFile, type LoggedSet } from "./schema.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2027, 0, 1);

const fixture = CycleFile.parse(windsurfCamp);

/** Shorthand: `[12, 10]` = 12 reps at 10 kg; `12` = 12 reps or seconds without a load. */
type Sets = (number | [value: number, weightKg: number])[];
const logged = (sets: Sets): LoggedSet[] =>
  sets.map((s) => (typeof s === "number" ? { value: s, weightKg: null } : { value: s[0], weightKg: s[1] }));

const session = (daysAgo: number, exerciseId: string, sets: Sets, range?: [number, number]): LoggedSession => ({
  startedAt: NOW - daysAgo * DAY,
  exercises: [{ exerciseId, sets: logged(sets), ...(range && { range }) }],
});

function next(exerciseId: string, history: LoggedSession[], changes: Partial<ProgressionInput> = {}) {
  const exercise = fixture.library.find((e) => e.id === exerciseId)!;
  const prescription = fixture.cycle.prescriptions.find((p) => p.exerciseId === exerciseId)!;
  return nextTarget({ exercise, prescription, equipment: fixture.profile.equipment, history, now: NOW, ...changes });
}
/** One exposure two days ago. */
const after = (exerciseId: string, sets: Sets, changes?: Partial<ProgressionInput>) =>
  next(exerciseId, [session(2, exerciseId, sets)], changes);
const withRange = (exerciseId: string, reps: [number, number]): Partial<ProgressionInput> => ({
  prescription: { ...fixture.cycle.prescriptions.find((p) => p.exerciseId === exerciseId)!, reps },
});
const withLoads = (name: string, loads: number[]): Partial<ProgressionInput> => ({
  equipment: fixture.profile.equipment.map((e) => (e.name === name ? { ...e, loads } : e)),
});
const target = (value: number, weightKg: number | null = null, suggestHarder = false) => ({
  target: value, weightKg, suggestHarder,
});

test("never logged: bottom of the range, no load", () => {
  expect(next("goblet-squat", [])).toEqual(target(8));
  expect(next("plank", [])).toEqual(target(30));
  expect(next("push-up", [session(1, "push-up", []), session(20, "plank", [40])])).toEqual(target(10));
});

test("R4, R5: the latest exposure decides, whatever the order of history", () => {
  const history = [session(9, "push-up", [12, 12]), session(2, "push-up", [18, 17]), session(5, "push-up", [11])];
  expect(next("push-up", history)).toEqual(target(18));
  expect(after("push-up", [4, 6])).toEqual(target(10));
});

describe("R1 weight_reps", () => {
  test("every set at the top: next listed load, bottom of the range", () => {
    expect(after("goblet-squat", [[15, 10], [16, 10]])).toEqual(target(8, 12));
    expect(after("pallof-press", [[12, 10], [12, 10]])).toEqual(target(8, 20));
  });

  test("below the top: same load, lowest reps + 1", () => {
    expect(after("goblet-squat", [[15, 10], [11, 10]])).toEqual(target(12, 10));
  });

  test("the heaviest load that reached the bottom counts", () => {
    expect(after("goblet-squat", [[3, 14], [12, 10], [12, 10]])).toEqual(target(13, 10));
    expect(after("goblet-squat", [[3, 14], [5, 10]])).toEqual(target(8, 14));
  });

  test("a set at another load, or without one, blocks a rise", () => {
    expect(after("one-arm-row", [[12, 10], [12, 12]])).toEqual(target(12, 12));
    expect(after("one-arm-row", [12, [12, 12]])).toEqual(target(12, 12));
  });

  test("only sets without a load: no load, reps follow", () => {
    expect(after("one-arm-row", [9, 10])).toEqual(target(10));
    expect(after("one-arm-row", [12, 12])).toEqual(target(12));
  });

  test("a logged load outside the list rises to the lowest listed one above it", () => {
    expect(after("one-arm-row", [[12, 11]])).toEqual(target(8, 12));
  });

  test("no usable load list: the load stays", () => {
    expect(after("one-arm-row", [[12, 10]], withLoads("single dumbbell", []))).toEqual(target(12, 10));
    expect(after("one-arm-row", [[12, 10]], { equipment: [] })).toEqual(target(12, 10));
    const exercise = fixture.library.find((e) => e.id === "one-arm-row")!;
    const twoLists = { exercise: { ...exercise, equipment: ["single dumbbell", "bands"] } };
    expect(after("one-arm-row", [[12, 10]], twoLists)).toEqual(target(12, 10));
  });
});

test("R2 reps: +1 up to the top, then the harder variant where there is one", () => {
  expect(after("scapular-pull-up", [9, 8])).toEqual(target(9));
  expect(after("scapular-pull-up", [9, 9])).toEqual(target(10));
  expect(after("scapular-pull-up", [10, 12])).toEqual(target(10, null, true));
  expect(after("push-up", [20, 20])).toEqual(target(20));
});

test("R3 duration: +5%, at least 5 s, whole seconds, up to the top, then the harder variant", () => {
  expect(after("plank", [45, 40])).toEqual(target(45));
  expect(after("steady-elliptical", [610])).toEqual(target(641));
  expect(after("plank", [58])).toEqual(target(60));
  expect(after("plank", [60])).toEqual(target(60, null, true));
  expect(after("dead-hang", [60])).toEqual(target(60));
});

test("R6: at the heaviest load reps go past the top, up to 5, then the harder variant", () => {
  const exercise = { ...fixture.library.find((e) => e.id === "pallof-press")!, harderVariant: "band-woodchop" };
  expect(after("pallof-press", [[12, 30], [13, 30]], { exercise })).toEqual(target(13, 30));
  expect(after("pallof-press", [[16, 30]], { exercise })).toEqual(target(17, 30));
  expect(after("pallof-press", [[17, 30], [18, 30]], { exercise })).toEqual(target(17, 30, true));
  expect(after("pallof-press", [[17, 30]])).toEqual(target(17, 30));
  expect(after("pallof-press", [[12, 35]])).toEqual(target(13, 35));
});

describe("R7: bottom missed", () => {
  const twice = (load: number, changes?: Partial<ProgressionInput>) =>
    next("one-arm-row", [session(5, "one-arm-row", [[8, load], [7, load]]), session(2, "one-arm-row", [[6, load]])], changes);

  test("once: same load, bottom of the range", () => {
    expect(after("one-arm-row", [[9, 12], [6, 12]])).toEqual(target(8, 12));
  });

  test("twice in a row: 10% off, rounded down to a listed load", () => {
    expect(twice(12)).toEqual(target(8, 10));
    expect(twice(15)).toEqual(target(8, 12));
  });

  test("a third miss drops again", () => {
    const misses = [[8, 12], [5, 12], [2, 10]].map(([ago, kg]) => session(ago!, "one-arm-row", [[6, kg!]]));
    expect(next("one-arm-row", misses)).toEqual(target(8, 8));
  });

  test("never rises: the lightest load stays, a lighter one too", () => {
    expect(twice(2)).toEqual(target(8, 2));
    expect(twice(1)).toEqual(target(8, 1));
    expect(twice(2.1)).toEqual(target(8, 2));
  });

  test("no load list: the load stays", () => {
    expect(twice(12, { equipment: [] })).toEqual(target(8, 12));
  });

  test("a set under the bottom at another load is no miss", () => {
    const history = [5, 2].map((ago) => session(ago, "one-arm-row", [[4, 14], [9, 12]]));
    expect(next("one-arm-row", history)).toEqual(target(10, 12));
  });

  test("each exposure is judged by its own range", () => {
    const history = [session(5, "one-arm-row", [[6, 12]], [6, 10]), session(2, "one-arm-row", [[6, 12]], [8, 12])];
    expect(next("one-arm-row", history)).toEqual(target(8, 12));
  });
});

describe("R8: 14 days without any session", () => {
  test("reps and seconds drop 10%, never under the bottom", () => {
    expect(next("push-up", [session(14, "push-up", [20, 19])])).toEqual(target(17));
    expect(next("push-up", [session(13.9, "push-up", [18])])).toEqual(target(19));
    expect(next("plank", [session(20, "plank", [60])])).toEqual(target(54));
    expect(next("plank", [session(20, "plank", [31])])).toEqual(target(30));
  });

  test("weight_reps: reps drop at the same load; under the bottom the load drops", () => {
    expect(next("pallof-press", [session(20, "pallof-press", [[11, 20]])])).toEqual(target(9, 20));
    expect(next("pallof-press", [session(20, "pallof-press", [[17, 30]])])).toEqual(target(12, 30));
    expect(next("pallof-press", [session(20, "pallof-press", [[8, 20]])])).toEqual(target(8, 10));
    expect(next("pallof-press", [session(20, "pallof-press", [8])])).toEqual(target(8));
  });

  test("range changed too: the load drops, bottom of the new range", () => {
    const history = [session(20, "one-arm-row", [[12, 12]], [8, 12])];
    expect(next("one-arm-row", history, withRange("one-arm-row", [6, 10]))).toEqual(target(6, 10));
  });

  test("a gap before other sessions still counts, once", () => {
    const history = [session(40, "push-up", [20]), session(20, "plank", [40]), session(2, "plank", [40])];
    expect(next("push-up", history)).toEqual(target(18));
  });

  test("other sessions close the gap; after one exposure the target follows the log again", () => {
    const steady = [session(20, "push-up", [15]), session(10, "plank", [40]), session(1, "plank", [40])];
    expect(next("push-up", steady)).toEqual(target(16));
    expect(next("push-up", [session(30, "push-up", [20]), session(2, "push-up", [18])])).toEqual(target(19));
  });
});

describe("R9: range changed", () => {
  test("weight_reps: same load, bottom of the new range, even after two misses or a full top", () => {
    const changed = withRange("one-arm-row", [6, 10]);
    expect(next("one-arm-row", [session(2, "one-arm-row", [[12, 12]], [8, 12])], changed)).toEqual(target(6, 12));
    const misses = [5, 2].map((ago) => session(ago, "one-arm-row", [[7, 12]], [8, 12]));
    expect(next("one-arm-row", misses, changed)).toEqual(target(6, 12));
  });

  test("the old range picks the load that counts", () => {
    const history = [session(2, "one-arm-row", [[6, 14], [12, 12]], [5, 12])];
    expect(next("one-arm-row", history)).toEqual(target(8, 14));
  });

  test("same or unknown range counts as unchanged", () => {
    expect(next("one-arm-row", [session(2, "one-arm-row", [[12, 12]], [8, 12])])).toEqual(target(8, 14));
    expect(after("one-arm-row", [[12, 12]])).toEqual(target(8, 14));
  });

  test("reps follow the log into the new range", () => {
    const at20 = [session(2, "push-up", [20], [10, 20])];
    expect(next("push-up", at20, withRange("push-up", [10, 25]))).toEqual(target(21));
    expect(next("push-up", at20, withRange("push-up", [5, 15]))).toEqual(target(15));
  });
});

/** 30–60 s, single dumbbell: 2–18 kg in steps of 2. */
describe("weight_duration", () => {
  const carry = (...sets: Sets) => after("suitcase-carry", sets);
  const carryRange = (seconds: [number, number]): Partial<ProgressionInput> => ({
    prescription: { ...fixture.cycle.prescriptions.find((p) => p.exerciseId === "suitcase-carry")!, seconds },
  });

  test("first time: bottom of the range, blank weight", () => {
    expect(next("suitcase-carry", [])).toEqual(target(30));
  });

  test("R1: every set at one load and at the top: next load, bottom of the range", () => {
    expect(carry([60, 12], [65, 12])).toEqual(target(30, 14));
    expect(carry([60, 12], [60, 14])).toEqual(target(60, 14));
  });

  test("R1, R3: below the top: same load, lowest time + 5%, at least 5 s, up to the top", () => {
    expect(carry([60, 12], [40, 12])).toEqual(target(45, 12));
    expect(carry([58, 12])).toEqual(target(60, 12));
    expect(next("suitcase-carry", [session(2, "suitcase-carry", [[200, 12]])], carryRange([60, 600]))).toEqual(target(210, 12));
  });

  test("R6: heaviest load at the top: both stay, then the harder variant", () => {
    const exercise = { ...fixture.library.find((e) => e.id === "suitcase-carry")!, harderVariant: "dead-hang" };
    expect(after("suitcase-carry", [[60, 18], [70, 18]], { exercise })).toEqual(target(60, 18, true));
    expect(after("suitcase-carry", [[55, 18]], { exercise })).toEqual(target(60, 18));
    expect(carry([60, 18])).toEqual(target(60, 18));
  });

  test("R7: bottom missed twice: the load drops", () => {
    expect(carry([20, 12])).toEqual(target(30, 12));
    expect(next("suitcase-carry", [5, 2].map((ago) => session(ago, "suitcase-carry", [[20, 12]])))).toEqual(target(30, 10));
  });

  test("R8: after 14 days the time drops, under the bottom the load", () => {
    expect(next("suitcase-carry", [session(20, "suitcase-carry", [[50, 12]])])).toEqual(target(45, 12));
    expect(next("suitcase-carry", [session(20, "suitcase-carry", [[31, 12]])])).toEqual(target(30, 10));
  });

  test("R9: range changed: same load, bottom of the new range", () => {
    const history = [session(2, "suitcase-carry", [[60, 12]], [30, 60])];
    expect(next("suitcase-carry", history, carryRange([20, 40]))).toEqual(target(20, 12));
  });

  test("R10, R11: the heaviest load that reached the bottom counts; an unlisted one rises to the next listed", () => {
    expect(carry([10, 16], [40, 12])).toEqual(target(45, 12));
    expect(carry([60, 13])).toEqual(target(30, 14));
  });

  test("sets from before weights: seconds go on, blank weight; a changed range starts at its bottom", () => {
    expect(carry(40, 45)).toEqual(target(45));
    expect(carry(60)).toEqual(target(60));
    const history = [session(2, "suitcase-carry", [60], [30, 60])];
    expect(next("suitcase-carry", history, carryRange([20, 40]))).toEqual(target(20));
  });
});
