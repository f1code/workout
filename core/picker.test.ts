import { describe, expect, test } from "vitest";
import { fixedLength, simulate } from "../harness/simulate.ts";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import { type HistorySession, pick, type PickedSession, PICKER_VERSION, type PickInput } from "./picker.ts";
import { CycleFile, type Exercise, type Prescription } from "./schema.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2027, 0, 1);

const fixture = CycleFile.parse(windsurfCamp);
const base: PickInput = { ...fixture, history: [], cyclePosition: 0, minutes: 45, now: NOW, seed: 1 };

test.each([
  [15, 1],
  [20, 2],
  [25, 2],
  [30, 2],
  [45, 3],
  [60, 4],
])("%i min sessions average about %i anchors", (minutes, expected) => {
  const sessions = [1, 2, 3, 4, 5, 6].flatMap((seed) => simulate(fixture, fixedLength(minutes), seed));
  const mean = sessions.flatMap(({ session }) => session.exercises).filter((e) => e.anchor).length / sessions.length;
  expect(Math.abs(mean - expected)).toBeLessThanOrEqual(0.75);
});

test("same inputs give the same session; another seed gives another", () => {
  expect(pick(structuredClone(base))).toEqual(pick(base));
  const ids = (seed: number) => pick({ ...base, seed }).exercises.map((e) => e.exerciseId);
  expect([2, 3, 4].map(ids)).not.toEqual([1, 1, 1].map(ids));
  expect(pick(base).pickerVersion).toBe(PICKER_VERSION);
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

type Spec = Partial<Prescription> & Pick<Exercise, "id" | "pattern"> & Partial<Pick<Exercise, "favorite" | "ban">>;

/** Default 15 min: budget 900 s, main time 600 s. Each exercise: 1 set of 155 s without rest, so 200 s with setup, unless its spec says otherwise. */
function pickFrom(specs: Spec[], input: Partial<PickInput> = {}, slotWeights = {}) {
  const file = CycleFile.parse({
    profile: fixture.profile,
    library: specs.map(({ id, pattern, favorite = false, ban = null }) => ({
      ...fixture.library[0]!, id, name: id, pattern, measure: "duration", perSide: false, equipment: [],
      favorite, ban,
    })),
    cycle: {
      ...fixture.cycle,
      phases: fixture.cycle.phases.map(({ name }) => ({ name, slotWeights })),
      prescriptions: specs.map(({ id, pattern: _, favorite: _f, ban: _b, ...changes }) => ({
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
/** The default slot sets off no recovery guard. */
const done = (
  exerciseId: string, daysAgo: number, sets = [75], slot: Prescription["slot"] = "accessory",
): HistorySession => ({ startedAt: NOW - daysAgo * DAY, exercises: [{ exerciseId, slot, sets }] });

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

  test("a favorite gets no head start", () => {
    const specs = two.map((a) => ({ ...a, seconds: [555, 555] as [number, number], favorite: a.id === "a" }));
    expect(ids(pickFrom(specs, { history: [done("a", 3), done("b", 5)] }))).toEqual(["b"]);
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

  test("a favorite counts double", () => {
    const [a, b] = [{ ...two[0]!, favorite: true }, two[1]!];
    expect(winners([a, { ...b, priority: 5 }])).toEqual(new Set(["a"]));
    expect(winners([a, b], [], { core: 2 })).toEqual(new Set(["a", "b"]));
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

describe("recovery guard", () => {
  const specs: Spec[] = [
    { id: "anchor", pattern: "squat", anchor: true },
    { id: "power", pattern: "squat", slot: "power" },
    { id: "accessory", pattern: "squat", slot: "accessory" },
    { id: "other", pattern: "hinge" },
  ];
  const all = ["power", "anchor", "other", "accessory"];
  const after = (...history: HistorySession[]) => ids(pickFrom(specs, { minutes: 60, history }));

  test("a pattern trained in strength or power under 36 h ago leaves both slots", () => {
    expect(after(done("anchor", 1.49, [75], "strength"))).toEqual(["other", "accessory"]);
    expect(after(done("power", 1.49, [75], "power"))).toEqual(["other", "accessory"]);
    expect(after(done("anchor", 1.5, [75], "strength"))).toEqual(all);
  });

  test("the slot comes from the log; exercises without a set do not count", () => {
    expect(after(done("accessory", 1, [75], "strength"))).toEqual(["other", "accessory"]);
    expect(after(done("anchor", 1, [75], "accessory"))).toEqual(all);
    expect(after(done("anchor", 1, [], "strength"))).toEqual(all);
  });
});

describe("health hold", () => {
  // 480 s each. Main time is 1440 s at 29 min, 1500 s at 30 min; the reserves add 300 s.
  const seconds: [number, number] = [435, 435];
  const goals = (["squat", "hinge", "lunge"] as const).map((pattern): Spec => ({ id: pattern, pattern, seconds, priority: 5 }));
  const health: Spec = { id: "health", pattern: "carry", seconds, priority: 1, focus: "health" };
  const picked = (specs: Spec[], minutes: number) => ids(pickFrom(specs, { minutes }));

  test("applies from 25 min of main time", () => {
    expect(picked([...goals, health], 29)).not.toContain("health");
    expect(picked([...goals, health], 30)).toContain("health");
    expect(picked([...goals, health], 30)).toHaveLength(3);
  });

  test("leaves goal exercises 70% of main time", () => {
    const large = { ...health, seconds: [755, 755] as [number, number] };
    const goal = (seconds: number): Spec => ({ ...goals[0]!, id: "goal", seconds: [seconds, seconds] });
    // 45 s of setup on top: 1050 s fits beside the 450 s held, 1055 s does not.
    expect(picked([goal(1005), large], 30)).toEqual(["goal"]);
    expect(picked([goal(1010), large], 30)).toEqual(["health"]);
  });

  test("counts anchors", () => {
    const anchor: Spec = { ...health, id: "anchor", pattern: "rotation", anchor: true };
    const session = picked([...goals, health, anchor], 30);
    expect(session).toHaveLength(3);
    expect(session).not.toContain("health");
  });

  test("time health cannot use goes to goal exercises", () => {
    expect(picked(goals, 30)).toHaveLength(3);
  });
});

describe("requested exercises", () => {
  const seconds: [number, number] = [355, 355];
  const specs: Spec[] = [
    { id: "anchor", pattern: "squat", anchor: true },
    { id: "requested", pattern: "squat", seconds, priority: 1, source: "requested" },
    { id: "other", pattern: "hinge", seconds, priority: 5 },
  ];
  const change = (changes: Partial<Spec>) => specs.map((s) => (s.id === "requested" ? { ...s, ...changes } : s));

  test("go first until their first logged set, even with a used pattern", () => {
    expect(ids(pickFrom(specs))).toEqual(["anchor", "requested"]);
    expect(ids(pickFrom(specs, { history: [done("requested", 5, [])] }))).toEqual(["anchor", "requested"]);
    expect(ids(pickFrom(specs, { history: [done("requested", 5)] }))).toEqual(["anchor", "other"]);
  });

  test("rank by score among themselves, used pattern or not", () => {
    const second: Spec = { id: "second", pattern: "lunge", seconds, priority: 2, source: "requested" };
    expect(ids(pickFrom([...specs, second]))).toEqual(["anchor", "second"]);
    expect(ids(pickFrom([...change({ priority: 3 }), second]))).toEqual(["anchor", "requested"]);
  });

  test("yield to budget, guard and ban", () => {
    expect(ids(pickFrom(change({ seconds: [900, 900] })))).toEqual(["anchor", "other"]);
    expect(ids(pickFrom(change({ ban: { reason: null, date: "2026-12-01" } })))).toEqual(["anchor", "other"]);
    expect(ids(pickFrom(specs, { history: [done("anchor", 1, [75], "strength")] }))).toEqual(["other"]);
  });

  test("override the health hold", () => {
    // Main time 1500 s, 450 s held: 1100 s fits only without the hold.
    const session = pickFrom([
      { id: "requested", pattern: "squat", seconds: [1055, 1055], priority: 1, source: "requested" },
      { id: "health", pattern: "hinge", seconds: [755, 755], priority: 5, focus: "health" },
    ], { minutes: 30 });
    expect(ids(session)).toEqual(["requested"]);
  });
});

test("banned exercises are never picked", () => {
  const ban = { reason: "hurts" as const, date: "2026-12-01" };
  const session = pickFrom([
    { id: "warmup", pattern: "squat", slot: "warmup", seconds: [75, 75], ban },
    { id: "anchor", pattern: "squat", anchor: true, ban },
    { id: "rotating", pattern: "hinge", ban },
    { id: "allowed", pattern: "lunge" },
  ], { minutes: 60 });
  expect(ids(session)).toEqual(["allowed"]);
});

test("a favorite warmup counts double, after the pattern match", () => {
  const warmup: Partial<Spec> = { slot: "warmup", seconds: [75, 75] };
  const specs = (matching: Spec["pattern"]): Spec[] => [
    { id: "main", pattern: matching },
    { id: "plain", pattern: "hinge", priority: 5, ...warmup },
    { id: "favorite", pattern: "lunge", favorite: true, ...warmup },
  ];
  expect(ids(pickFrom(specs("squat")))).toEqual(["favorite", "main"]);
  expect(ids(pickFrom(specs("hinge")))).toEqual(["plain", "main"]);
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
