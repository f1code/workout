import { describe, expect, test } from "vitest";
import { cyclePosition, trainedMinutes } from "./estimate.ts";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import { type HistorySession, pick, type PickedSession, PICKER_VERSION, type PickInput } from "./picker.ts";
import { CycleFile, type Exercise, type Prescription, SLOTS } from "./schema.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2027, 0, 1);

const fixture = CycleFile.parse(windsurfCamp);
const base: PickInput = { ...fixture, history: [], cyclePosition: 0, minutes: 45, now: NOW, seed: 1 };

const seconds = (exercises: PickedSession["exercises"]) => exercises.reduce((sum, e) => sum + e.estimatedSeconds, 0);

/** The user completes every set at target, with 1–4 days between sessions, until the cycle ends. */
function simulate(minutes: number, seed: number) {
  const restSec = new Map(fixture.cycle.prescriptions.map((p) => [p.exerciseId, p.restSec]));
  const history: HistorySession[] = [];
  const trained: number[] = [];
  const sessions: PickedSession[] = [];
  let now = NOW;
  for (let position = 0; position < fixture.cycle.totalMinutes; position = cyclePosition(trained, 0)) {
    const session = pick({ ...base, history, cyclePosition: position, minutes, now, seed: seed * 1000 + sessions.length });
    const exercises = session.exercises.map((e) => ({
      exerciseId: e.exerciseId, restSec: restSec.get(e.exerciseId)!, sets: Array<number>(e.sets).fill(e.target),
    }));
    sessions.push(session);
    history.push({ startedAt: now, exercises });
    trained.push(trainedMinutes(exercises, fixture.library));
    now += (1 + ((seed + sessions.length) % 4)) * DAY;
  }
  return sessions;
}

describe("full cycles on the windsurf fixture", () => {
  const rx = new Map(fixture.cycle.prescriptions.map((p) => [p.exerciseId, p]));

  test.each([
    [15, 1],
    [17, undefined],
    [18, undefined],
    [19, undefined],
    [30, 2],
    [45, 3],
    [60, 4],
    [120, undefined],
  ])("%i min", (minutes, expectedAnchors) => {
    const sessions = [1, 2, 3, 4, 5, 6].flatMap((seed) => simulate(minutes, seed));
    expect(new Set(sessions.map((s) => s.phase))).toEqual(new Set(["base", "build", "peak"]));

    const budget = minutes * 60;
    const reserve = Math.max(budget * 0.1, 180) + Math.max(budget * 0.05, 120);
    for (const { phase, exercises, estimatedSeconds } of sessions) {
      expect(estimatedSeconds).toBe(seconds(exercises));
      expect(estimatedSeconds).toBeLessThanOrEqual(budget);
      expect(estimatedSeconds).toBeGreaterThanOrEqual(budget * 0.85);

      const slots = exercises.map((e) => SLOTS.indexOf(e.slot));
      expect(slots).toEqual(slots.toSorted((a, b) => a - b));
      expect(exercises.some((e) => e.slot === "warmup")).toBe(true);
      expect(exercises.some((e) => e.slot === "cooldown")).toBe(true);

      expect(new Set(exercises.map((e) => e.exerciseId)).size).toBe(exercises.length);
      for (const { exerciseId, sets } of exercises) {
        const { phases, minSets, sets: maxSets } = rx.get(exerciseId)!;
        expect(phases).toContain(phase);
        expect(sets).toBeGreaterThanOrEqual(minSets);
        expect(sets).toBeLessThanOrEqual(maxSets);
      }

      const anchors = exercises.filter((e) => e.anchor);
      expect(anchors.length).toBeGreaterThan(0);
      const longest = Math.max(...anchors.map((a) => a.estimatedSeconds));
      expect(seconds(anchors)).toBeLessThanOrEqual((budget - reserve) / 2 + longest);
    }

    if (expectedAnchors) {
      const mean = sessions.flatMap((s) => s.exercises).filter((e) => e.anchor).length / sessions.length;
      expect(Math.abs(mean - expectedAnchors)).toBeLessThanOrEqual(0.75);
    }
  });

  test("same inputs give the same session; another seed gives another", () => {
    expect(pick(structuredClone(base))).toEqual(pick(base));
    const ids = (seed: number) => pick({ ...base, seed }).exercises.map((e) => e.exerciseId);
    expect([2, 3, 4].map(ids)).not.toEqual([1, 1, 1].map(ids));
    expect(pick(base).pickerVersion).toBe(PICKER_VERSION);
  });
});

test.each([
  [0, "base"],
  [539.9, "base"],
  [540 - 1e-10, "build"],
  [540, "build"],
  [1079.9, "build"],
  [1080, "peak"],
  [1620, "peak"],
  [5000, "peak"],
])("position %d is in %s", (position, phase) => {
  expect(pick({ ...base, cyclePosition: position }).phase).toBe(phase);
});

type Spec = Partial<Prescription> & Pick<Exercise, "id" | "pattern">;

/** Default 15 min: budget 900 s, main time 600 s. Each exercise: 1 set of 155 s without rest, so 200 s with setup, unless its spec says otherwise. */
function pickFrom(specs: Spec[], input: Partial<PickInput> = {}, slotWeights = {}) {
  const file = CycleFile.parse({
    profile: fixture.profile,
    library: specs.map(({ id, pattern }) => ({
      ...fixture.library[0]!, id, name: id, pattern, measure: "duration", perSide: false, equipment: [],
    })),
    cycle: {
      ...fixture.cycle,
      phases: fixture.cycle.phases.map(({ name }) => ({ name, slotWeights })),
      prescriptions: specs.map(({ id, pattern: _, ...changes }) => ({
        exerciseId: id, slot: "strength", focus: "goal", anchor: false, anchorByUser: false, priority: 3,
        phases: ["base"], sets: 1, minSets: 1, seconds: [155, 170], restSec: 0, source: "generated", replaces: null,
        ...changes,
      })),
    },
  });
  return pick({ ...base, minutes: 15, ...file, ...input });
}
const ids = (session: PickedSession) => session.exercises.map((e) => e.exerciseId);
const setsById = (session: PickedSession) => Object.fromEntries(session.exercises.map((e) => [e.exerciseId, e.sets]));
const done = (exerciseId: string, daysAgo: number, sets = [75]): HistorySession =>
  ({ startedAt: NOW - daysAgo * DAY, exercises: [{ exerciseId, sets }] });

describe("anchors", () => {
  const two: Spec[] = [
    { id: "a", pattern: "squat", anchor: true },
    { id: "b", pattern: "hinge", anchor: true },
  ];

  test("longest since last done goes first, never done before all", () => {
    const first = (history: HistorySession[]) => ids(pickFrom(two.map((a) => ({ ...a, seconds: [555, 555] })), { history }));
    expect(first([done("a", 3), done("b", 2)])).toEqual(["a"]);
    expect(first([done("a", 3), done("b", 5)])).toEqual(["b"]);
    expect(first([done("a", 9), done("b", 5), done("a", 1)])).toEqual(["b"]);
    expect(first([done("a", 100)])).toEqual(["b"]);
    expect(first([done("a", 100), done("b", 5, [])])).toEqual(["b"]);
  });

  test("stop at half of main time; the rest passes to rotating exercises", () => {
    const anchors: Spec[] = (["squat", "hinge", "lunge"] as const).map((pattern) => ({ id: pattern, pattern, anchor: true }));
    const session = pickFrom([...anchors, { id: "r1", pattern: "carry" }, { id: "r2", pattern: "rotation" }]);
    expect(session.exercises.filter((e) => e.anchor)).toHaveLength(2);
    expect(ids(session)).toEqual(expect.arrayContaining(["r1", "r2"]));
  });

  test("one that does not fit gives way to the next", () => {
    const history = [done("a", 9), done("b", 1)];
    expect(ids(pickFrom([{ ...two[0]!, seconds: [600, 600] }, two[1]!], { history }))).toEqual(["b"]);
  });

  test("run at minSets in short sessions, then regain sets from leftover time", () => {
    const anchor: Spec = { id: "a", pattern: "squat", anchor: true, sets: 3, minSets: 1 };
    const rotating: Spec = { id: "r", pattern: "hinge" };
    expect(setsById(pickFrom([anchor, { ...rotating, seconds: [605, 605] }]))).toEqual({ a: 1, r: 1 });
    expect(setsById(pickFrom([anchor, rotating]))).toEqual({ a: 3, r: 1 });
  });

  test("regained sets keep anchor time at most half of main time plus one anchor", () => {
    const anchors: Spec[] = two.map((a) => ({ ...a, sets: 4, minSets: 1, seconds: [100, 100] }));
    // Half of main time is 300 s. 2 sets take 245 s, 3 take 345 s, 4 take 445 s; time is left for a third.
    const session = pickFrom(anchors, { history: [done("a", 5), done("b", 1)] });
    expect(setsById(session)).toEqual({ a: 4, b: 2 });
  });
});

describe("rotating exercises", () => {
  const two: Spec[] = [
    { id: "a", pattern: "squat", seconds: [555, 555] },
    { id: "b", pattern: "hinge", slot: "core", seconds: [555, 555] },
  ];
  const seeds = Array.from({ length: 20 }, (_, i) => i);
  const winners = (specs: Spec[], history: HistorySession[] = [], weights = {}) =>
    new Set(seeds.flatMap((seed) => ids(pickFrom(specs, { history, seed }, weights))));

  test("score multiplies priority, staleness and slot weight; the seed breaks ties", () => {
    expect(winners(two)).toEqual(new Set(["a", "b"]));
    expect(winners([two[0]!, { ...two[1]!, priority: 4 }])).toEqual(new Set(["b"]));
    expect(winners(two, [], { core: 2 })).toEqual(new Set(["b"]));
    expect(winners(two, [done("a", 13)])).toEqual(new Set(["b"]));
    expect(winners(two, [done("a", 15)])).toEqual(new Set(["a"]));
    expect(winners(two, [done("a", 0.1), done("b", 0.9)])).toEqual(new Set(["a", "b"]));
  });

  test("patterns repeat only when no unused one fits, anchors' patterns included", () => {
    const specs: Spec[] = [
      { id: "anchor", pattern: "squat", anchor: true },
      { id: "squat", pattern: "squat", priority: 5 },
      { id: "hinge", pattern: "hinge", priority: 1 },
    ];
    expect(ids(pickFrom(specs.map((s) => ({ ...s, seconds: [305, 305] }))))).toEqual(["anchor", "hinge"]);
    expect(ids(pickFrom(specs))).toEqual(["anchor", "squat", "hinge"]);
  });

  test("unused reserve time goes to more exercises, then to sets", () => {
    const specs = (["squat", "hinge", "lunge", "carry"] as const).map((pattern): Spec => ({ id: pattern, pattern, sets: 2 }));
    const sets = (from: Spec[]) => pickFrom(from).exercises.map((e) => e.sets).toSorted();
    // Main time holds two exercises at 2 sets.
    expect(sets(specs.map((s) => ({ ...s, seconds: [100, 100] })))).toEqual([1, 2, 2, 2]);
    // Main time holds 2 + 1 sets.
    expect(sets(specs.slice(0, 2))).toEqual([2, 2]);
  });

  test("last pick shrinks to minSets", () => {
    const specs: Spec[] = [
      { id: "a", pattern: "squat", priority: 5, sets: 3, seconds: [180, 180] },
      { id: "b", pattern: "hinge", sets: 3, seconds: [180, 180] },
    ];
    expect(setsById(pickFrom(specs))).toEqual({ a: 3, b: 1 });
  });
});

test("warmups and cooldowns match main patterns before score; others fill the rest", () => {
  const specs: Spec[] = [
    { id: "main", pattern: "squat" },
    { id: "warm-match", pattern: "squat", slot: "warmup", priority: 1, seconds: [75, 75] },
    { id: "warm-other", pattern: "hinge", slot: "warmup", priority: 5, seconds: [75, 75] },
    { id: "cool-match", pattern: "squat", slot: "cooldown", priority: 1, seconds: [75, 75] },
    { id: "cool-other", pattern: "hinge", slot: "cooldown", priority: 5, seconds: [75, 75] },
  ];
  expect(ids(pickFrom(specs))).toEqual(["warm-match", "main", "cool-match"]);
  // At 60 min the reserves hold 6 and 3 min.
  expect(ids(pickFrom(specs, { minutes: 60 }))).toEqual(["warm-other", "warm-match", "main", "cool-match"]);
});

test("order: slot, anchors first, then score", () => {
  const session = pickFrom([
    { id: "core", pattern: "carry", slot: "core", priority: 5 },
    { id: "low", pattern: "lunge", priority: 2 },
    { id: "high", pattern: "hinge", priority: 4 },
    { id: "anchor", pattern: "squat", anchor: true, priority: 1 },
    { id: "power", pattern: "rotation", slot: "power", priority: 1 },
  ], { minutes: 60 });
  expect(ids(session)).toEqual(["power", "anchor", "high", "low", "core"]);
});

test("a small pool gives a shorter session and its true estimate; other phases stay out", () => {
  const session = pickFrom([
    { id: "a", pattern: "squat", anchor: true },
    { id: "b", pattern: "hinge" },
    { id: "later", pattern: "lunge", phases: ["build"] },
  ], { minutes: 60 });
  expect(ids(session)).toEqual(["a", "b"]);
  expect(session.exercises[0]).toMatchObject({ slot: "strength", sets: 1, target: 155, estimatedSeconds: 200 });
  expect(session.estimatedSeconds).toBe(400);
});
