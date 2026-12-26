import { describe, expect, test } from "vitest";
import { fixedLength, simulate } from "../harness/simulate.ts";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import {
  adjust, type HistorySession, pick, type PickedSession, PICKER_VERSION, type PickInput, swapCandidates,
} from "./picker.ts";
import { CycleFile, type Exercise, isMain, type LoggedSet, type Prescription, type Session } from "./schema.ts";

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

type Spec = Partial<Prescription> & Pick<Exercise, "id" | "pattern"> & Partial<Pick<Exercise, "favorite" | "ban" | "harderVariant">>;

/** Default 15 min: budget 900 s, main time 600 s. Each exercise: 1 set of 155 s without rest, so 200 s with setup, unless its spec says otherwise. */
function inputFrom(specs: Spec[], input: Partial<PickInput> = {}, slotWeights = {}): PickInput {
  const file = CycleFile.parse({
    profile: fixture.profile,
    library: specs.map(({ id, pattern, favorite = false, ban = null, harderVariant = null }) => ({
      ...fixture.library[0]!, id, name: id, pattern, measure: "duration", perSide: false, equipment: [],
      favorite, ban, harderVariant,
    })),
    cycle: {
      ...fixture.cycle,
      phases: fixture.cycle.phases.map(({ name }) => ({ name, slotWeights })),
      prescriptions: specs.map(({ id, pattern: _, favorite: _f, ban: _b, harderVariant: _h, ...changes }) => ({
        exerciseId: id, slot: "strength", focus: "goal", anchor: false, anchorByUser: false, priority: 3,
        phases: ["base"], sets: 1, minSets: 1, seconds: [155, 170], restSec: 0, source: "generated", replaces: null,
        ...changes,
      })),
    },
  });
  return { ...base, minutes: 15, ...file, ...input };
}
const pickFrom = (...args: Parameters<typeof inputFrom>) => pick(inputFrom(...args));
const ids = (session: Pick<PickedSession, "exercises">) => session.exercises.map((e) => e.exerciseId);
const setsById = (session: Pick<PickedSession, "exercises">) => Object.fromEntries(session.exercises.map((e) => [e.exerciseId, e.sets]));
/** The default slot sets off no recovery guard. */
const done = (
  exerciseId: string, daysAgo: number, sets = [75], slot: Prescription["slot"] = "accessory",
): HistorySession => ({ startedAt: NOW - daysAgo * DAY, exercises: [{ exerciseId, slot, sets: sets.map((value) => ({ value, weightKg: null })) }] });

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

describe("targets", () => {
  const top: Spec[] = [{ id: "easy", pattern: "squat", harderVariant: "hard" }, { id: "hard", pattern: "squat" }];
  const suggests = (change: (input: PickInput) => PickInput = (input) => input) => {
    const input = inputFrom(top, { history: [done("easy", 2, [170])] });
    const unprescribed = { ...input.cycle, prescriptions: input.cycle.prescriptions.filter((p) => p.exerciseId === "easy") };
    return pick(change({ ...input, cycle: unprescribed })).exercises.find((e) => e.exerciseId === "easy")!.suggestHarder;
  };

  test("follow the log, and so do the estimates", () => {
    const [exercise] = pickFrom([{ id: "a", pattern: "squat" }], { history: [done("a", 2, [160])] }).exercises;
    expect(exercise).toMatchObject({ target: 168, weightKg: null, estimatedSeconds: 213 });
  });

  test("carry the load the equipment allows", () => {
    const sets: LoggedSet[] = Array(3).fill({ value: 15, weightKg: 10 });
    const history: HistorySession[] = [
      { startedAt: NOW - 3 * DAY, exercises: [{ exerciseId: "goblet-squat", slot: "strength", sets }] },
    ];
    const only = { ...fixture.cycle, prescriptions: fixture.cycle.prescriptions.filter((p) => p.exerciseId === "goblet-squat") };
    const squat = (input: Partial<PickInput>) => pick({ ...base, cycle: only, ...input }).exercises[0];
    expect(squat({ history })).toMatchObject({ target: 8, weightKg: 12 });
    expect(squat({ history, profile: { equipment: [] } })).toMatchObject({ target: 15, weightKg: 10 });
    expect(squat({})).toMatchObject({ target: 8, weightKg: null });
  });

  test("suggest a harder variant only if unbanned, in the library and nowhere in the cycle", () => {
    const ban = { reason: null, date: "2026-12-01" };
    expect(suggests()).toBe(true);
    expect(suggests((input) => ({ ...input, history: [done("easy", 2, [160])] }))).toBe(false);
    expect(suggests((input) => ({ ...input, library: input.library.map((e) => (e.id === "hard" ? { ...e, ban } : e)) }))).toBe(false);
    expect(suggests((input) => ({ ...input, library: input.library.filter((e) => e.id !== "hard") }))).toBe(false);
    const later = inputFrom(top.map((s) => (s.id === "hard" ? { ...s, phases: ["peak"] } : s))).cycle;
    expect(suggests((input) => ({ ...input, cycle: later }))).toBe(false);
  });
});

test("warmups and cooldowns gain sets only while the session fills under 85%", () => {
  // 3 sets pass each reserve. Warmup: 1 set 95 s, 3 sets 195 s, reserve 180 s. Cooldown: 85 s, 165 s, 120 s.
  const session = (main: number) =>
    setsById(pickFrom([
      { id: "warm", pattern: "squat", slot: "warmup", sets: 3, seconds: [50, 50] },
      { id: "main", pattern: "squat", seconds: [main, main] },
      { id: "cool", pattern: "squat", slot: "cooldown", sets: 3, seconds: [40, 40] },
    ].map((s) => ({ ...s, minSets: 1 }) as Spec)));
  // 95 + 85 + 45 + 540 = 765 s: 85% of 900 s.
  expect(session(540)).toEqual({ warm: 1, main: 1, cool: 1 });
  // Of 136 s left the warmup takes 100: too little for a 40 s cooldown set.
  expect(session(539)).toEqual({ warm: 3, main: 1, cool: 1 });
  expect(session(450)).toEqual({ warm: 3, main: 1, cool: 3 });
});

describe("reshuffle", () => {
  const seconds: [number, number] = [555, 555];
  const pair = (changes: Partial<Spec> = {}): Spec[] => [
    { id: "a", pattern: "squat", seconds, ...changes },
    { id: "b", pattern: "hinge", seconds, ...changes },
  ];

  test("halves the staleness of a rotating exercise once per showing", () => {
    const specs = pair();
    const history = [done("a", 13), done("b", 5)];
    const shown = (...ids_: string[][]) => ids(pickFrom(specs, { history, shown: ids_ }));
    expect(shown()).toEqual(["a"]);
    // 6.5 days against 5; the empty last proposal keeps the fallback out.
    expect(shown(["a"], [])).toEqual(["a"]);
    expect(shown(["a"], ["a"], [])).toEqual(["b"]);
  });

  test("halves days since last done of an anchor", () => {
    const history = [done("a", 9), done("b", 5)];
    expect(ids(pickFrom(pair({ anchor: true }), { history }))).toEqual(["a"]);
    expect(ids(pickFrom(pair({ anchor: true }), { history, shown: [["a"], []] }))).toEqual(["b"]);
  });

  test("brings in a new main exercise where halving alone does not", () => {
    const history = [done("a", 100), done("b", 1)];
    for (const anchor of [false, true]) {
      expect(ids(pickFrom(pair({ anchor }), { history, shown: [["a"], []] }))).toEqual(["a"]);
      expect(ids(pickFrom(pair({ anchor }), { history, shown: [["a"]] }))).toEqual(["b"]);
    }
  });

  test("the new one precedes requested exercises, overrides pattern and health hold, and gives way where it does not fit", () => {
    const [a, b] = pair() as [Spec, Spec];
    const history = [done("b", 1)];
    expect(ids(pickFrom([{ ...a, source: "requested" }, b], { history, shown: [["a"]] }))).toEqual(["b"]);
    const long: Spec = { id: "long", pattern: "lunge", priority: 5, seconds: [900, 900] };
    expect(ids(pickFrom([{ ...a, source: "requested" }, b, long], { history, shown: [["a"]] }))).toEqual(["b"]);
    const held: Spec[] = [
      { id: "health", pattern: "squat", focus: "health", priority: 5, seconds: [1055, 1055] },
      { id: "goal", pattern: "squat", priority: 1, seconds: [1155, 1155] },
    ];
    expect(ids(pickFrom(held, { minutes: 30, shown: [["health"]] }))).toEqual(["goal"]);
  });

  test("returns the usual session where nothing else fits", () => {
    const specs: Spec[] = [pair()[0]!, { id: "long", pattern: "hinge", seconds: [900, 900] }];
    expect(ids(pickFrom(specs, { shown: [["a"]] }))).toEqual(["a"]);
  });
});

describe("swap", () => {
  const specs: Spec[] = [
    { id: "old", pattern: "squat" },
    { id: "stays", pattern: "lunge" },
    { id: "same-low", pattern: "squat", slot: "core", priority: 1 },
    { id: "same-high", pattern: "squat", priority: 2, anchor: true },
    { id: "slot-high", pattern: "hinge", priority: 5 },
    { id: "slot-low", pattern: "carry", priority: 4 },
    { id: "neither", pattern: "carry", slot: "core", priority: 5 },
    { id: "warm-squat", pattern: "squat", slot: "warmup", priority: 5 },
  ];
  const shown = (...of: string[]) =>
    of.map((exerciseId) => ({
      exerciseId, slot: specs.find((s) => s.id === exerciseId)?.slot ?? "strength" as const, estimatedSeconds: 200,
    }));
  const candidates = (from: Spec[], leaveOut: string[] = [], input: Partial<PickInput> = {}) =>
    swapCandidates(inputFrom(from, input), shown("old", "stays"), "old", leaveOut);
  const names = (...args: Parameters<typeof candidates>) => candidates(...args).map((e) => e.exerciseId);

  test("same pattern first, then same slot, each by score; at most 3", () => {
    expect(names(specs)).toEqual(["same-high", "same-low", "slot-high"]);
    expect(names(specs, ["same-high"])).toEqual(["same-low", "slot-high", "slot-low"]);
    expect(names(specs, ["same-high", "same-low", "slot-high"])).toEqual(["slot-low"]);
    expect(names(specs.slice(0, 2))).toEqual([]);
  });

  test("leaves out banned, recovering and other-phase exercises", () => {
    const change = (id: string, changes: Partial<Spec>) => specs.map((s) => (s.id === id ? { ...s, ...changes } : s));
    expect(names(change("same-high", { ban: { reason: null, date: "2026-12-01" } }))).not.toContain("same-high");
    expect(names(change("same-high", { phases: ["build"] }))).not.toContain("same-high");
    const history = [done("old", 1, [75], "strength")];
    expect(names(specs, [], { history })).toEqual(["same-low", "slot-high", "slot-low"]);
  });

  test("a warmup gives way to warmups only", () => {
    const warm: Partial<Spec> = { slot: "warmup", seconds: [75, 75] };
    const input = inputFrom([
      { id: "old", pattern: "squat", ...warm },
      { id: "main", pattern: "squat", priority: 5 },
      { id: "other", pattern: "hinge", priority: 5, ...warm },
      { id: "same", pattern: "squat", priority: 1, ...warm },
    ]);
    const session = [{ exerciseId: "old", slot: "warmup" as const, estimatedSeconds: 120 }];
    expect(swapCandidates(input, session, "old", []).map((e) => e.exerciseId)).toEqual(["same", "other"]);
  });

  test("runs at full sets where the minutes allow, else at minSets, even past them", () => {
    const dose = (minutes: number) =>
      candidates([...specs.slice(0, 2), { id: "new", pattern: "squat", sets: 3 }], [], { minutes });
    // 510 s at 3 sets, 200 s at 1, beside 200 s of the other exercise.
    expect(dose(12)).toEqual([
      { exerciseId: "new", slot: "strength", anchor: false, sets: 3, target: 155, weightKg: null, suggestHarder: false, estimatedSeconds: 510 },
    ]);
    expect(dose(11)).toMatchObject([{ sets: 1, estimatedSeconds: 200 }]);
    expect(dose(1)).toMatchObject([{ sets: 1, estimatedSeconds: 200 }]);
  });

  test("ties go by seeded hash", () => {
    const tied = [...specs.slice(0, 2), ...["x", "y"].map((id): Spec => ({ id, pattern: "squat" }))];
    const orders = [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => names(tied, [], { seed }).join());
    expect(new Set(orders)).toEqual(new Set(["x,y", "y,x"]));
  });
});

type Row = Session["exercises"][number];

/** `logged` sets at target, then open ones up to `sets`. */
const toRow = (
  { exerciseId, slot, anchor, sets, target }: Pick<PickedSession["exercises"][number], "exerciseId" | "slot" | "anchor" | "sets" | "target">,
  restSec: number,
  logged = 0,
): Row => ({
  exerciseId, slot, anchor, sets, target, restSec,
  log: Array.from({ length: sets }, (_, i) => (i < logged ? { value: target, weightKg: null } : null)),
});

describe("adjust", () => {
  // 1 set takes 145 s, each further one 100 s.
  const dose: Partial<Spec> = { seconds: [100, 100] };
  /** `state`: rows in session order, as [logged, all] sets. */
  const adjusted = (
    specs: Spec[],
    state: Record<string, [logged: number, sets: number]>,
    minutes: number,
    leaveOut: string[] = [],
    changes: Partial<PickInput> = {},
  ) => {
    const input = inputFrom(specs.map((s) => ({ ...dose, ...s })), { minutes, ...changes });
    const rows = Object.entries(state).map(([exerciseId, [logged, sets]]) => {
      const p = input.cycle.prescriptions.find((q) => q.exerciseId === exerciseId);
      return toRow({ exerciseId, slot: p?.slot ?? "strength", anchor: p?.anchor ?? false, sets, target: p?.seconds?.[0] ?? 100 }, 0, logged);
    });
    return adjust(input, rows, leaveOut);
  };
  const cooldown: Spec = { id: "cool", pattern: "squat", slot: "cooldown", seconds: [75, 75] };

  describe("less time", () => {
    const specs: Spec[] = [
      { id: "done", pattern: "carry", priority: 1 },
      { id: "low", pattern: "squat", priority: 2, sets: 3 },
      { id: "high", pattern: "hinge", priority: 4 },
      cooldown,
      { id: "joins", pattern: "lunge", priority: 5, seconds: [5, 5] },
    ];

    test("the lowest score goes first; logged exercises and the cooldown stay; none joins", () => {
      // high 145 s, cooldown 120 s: 265 s.
      const session = adjusted(specs, { done: [1, 1], low: [0, 1], high: [0, 1], cool: [0, 1] }, 5);
      expect(setsById(session)).toEqual({ done: 1, high: 1, cool: 1 });
      expect(session.estimatedSeconds).toBe(265);
    });

    test("the lowest scorer shrinks where that is enough, not under minSets", () => {
      const state: Record<string, [number, number]> = { done: [1, 1], low: [0, 3], high: [0, 1], cool: [0, 1] };
      const at = (minutes: number, minSets: number) =>
        setsById(adjusted(specs.map((s) => (s.id === "low" ? { ...s, minSets } : s)), state, minutes));
      expect(at(9, 1)).toEqual({ done: 1, low: 2, high: 1, cool: 1 });
      expect(at(9, 3)).toEqual({ done: 1, high: 1, cool: 1 });
    });

    test("open sets of the exercise in progress count; what must stay may run past the time", () => {
      const session = adjusted(specs, { low: [1, 3], high: [0, 1], cool: [0, 1] }, 2);
      expect(setsById(session)).toEqual({ low: 3, cool: 1 });
      expect(session.exercises.map((e) => e.estimatedSeconds)).toEqual([200, 120]);
      expect(session.estimatedSeconds).toBe(320);
    });

    const anchored: Spec[] = [
      { id: "old", pattern: "squat", anchor: true, priority: 1, sets: 3, seconds: [105, 105] },
      { id: "recent", pattern: "hinge", anchor: true, priority: 2, seconds: [110, 110] },
      { id: "rotating", pattern: "lunge", priority: 5 },
    ];
    const history = [done("old", 9), done("recent", 8)];

    test("anchors stay up to half of main time, longest since last done first", () => {
      const state: Record<string, [number, number]> = { old: [0, 1], recent: [0, 1], rotating: [0, 1] };
      expect(ids(adjusted(anchored, state, 296 / 60, [], { history }))).toEqual(["old", "rotating"]);
      expect(ids(adjusted(anchored, state, 3, [], { history }))).toEqual(["old"]);
    });

    test("a logged anchor fills the half", () => {
      const state: Record<string, [number, number]> = { recent: [1, 1], old: [0, 1], rotating: [0, 1] };
      // 155 s logged of 306 s of main time; the older anchor would fit.
      expect(ids(adjusted(anchored, state, 151 / 60, [], { history }))).toEqual(["recent", "rotating"]);
    });

    test("an anchor drops to minSets where only that fits", () => {
      const state: Record<string, [number, number]> = { old: [0, 3], rotating: [0, 1] };
      expect(setsById(adjusted(anchored, state, 3, [], { history }))).toEqual({ old: 1 });
    });

    test("under 15 min of main time an anchor runs at minSets before rotating exercises lose sets", () => {
      const from: Spec[] = [
        { id: "anchor", pattern: "squat", anchor: true, sets: 3 },
        { id: "rotating", pattern: "hinge", sets: 5 },
      ];
      // 345 s and 545 s; at 14 min the anchor regains one set.
      expect(setsById(adjusted(from, { anchor: [0, 3], rotating: [0, 5] }, 14))).toEqual({ anchor: 2, rotating: 5 });
    });

    test("time left over adds sets to rotating exercises, though logged anchors exceed their half", () => {
      const from: Spec[] = [
        { id: "x", pattern: "squat", anchor: true, sets: 4 },
        { id: "y", pattern: "carry", anchor: true, sets: 4 },
        { id: "keeps", pattern: "hinge", priority: 5, sets: 2 },
        { id: "goes", pattern: "lunge", priority: 1, sets: 2, minSets: 2 },
      ];
      const session = adjusted(from, { x: [4, 4], y: [4, 4], keeps: [0, 1], goes: [0, 2] }, 5);
      expect(setsById(session)).toEqual({ x: 4, y: 4, keeps: 2 });
    });

    test("warmups keep their reserve until a main exercise has a logged set", () => {
      const from: Spec[] = [
        { id: "warm-high", pattern: "squat", slot: "warmup", priority: 2 },
        { id: "warm-low", pattern: "hinge", slot: "warmup", priority: 1 },
        { id: "main", pattern: "squat", priority: 5 },
        { id: "next", pattern: "hinge", priority: 5 },
      ];
      const state = (logged: number): Record<string, [number, number]> => ({
        "warm-high": [0, 1], "warm-low": [0, 1], main: [logged, 1], next: [0, 1],
      });
      expect(ids(adjusted(from, state(0), 5))).toHaveLength(2);
      expect(ids(adjusted(from, state(0), 5))[0]).toBe("warm-high");
      expect(ids(adjusted(from, state(1), 3))).toEqual(["main", "next"]);
    });

    test("an exercise whose prescription left the cycle goes first, unless logged", () => {
      const input = inputFrom(specs.map((s) => ({ ...dose, ...s })), { minutes: 3 });
      const gone = { ...input.cycle, prescriptions: input.cycle.prescriptions.filter((p) => p.exerciseId !== "high") };
      const session = (logged: number) =>
        adjusted(specs, { high: [logged, 1], low: [0, 1] }, 146 / 60, [], { cycle: gone });
      expect(ids(session(0))).toEqual(["low"]);
      expect(ids(session(1))).toEqual(["high", "low"]);
    });
  });

  describe("more time", () => {
    const specs: Spec[] = [
      { id: "warm", pattern: "squat", slot: "warmup" },
      { id: "warm-new", pattern: "hinge", slot: "warmup" },
      { id: "power", pattern: "rotation", slot: "power" },
      { id: "first", pattern: "squat" },
      { id: "core", pattern: "carry", slot: "core" },
      cooldown,
      { id: "strength", pattern: "hinge" },
      { id: "same", pattern: "squat", priority: 5 },
    ];
    const state: Record<string, [number, number]> = { warm: [1, 1], first: [1, 1], core: [0, 1], cool: [0, 1] };

    test("main exercises join below the last logged one, in slot order; no warmup joins", () => {
      expect(ids(adjusted(specs, state, 60))).toEqual(["warm", "first", "power", "same", "strength", "core", "cool"]);
      expect(ids(adjusted(specs, { ...state, core: [1, 1] }, 60)).slice(0, 3)).toEqual(["warm", "first", "core"]);
    });

    test("patterns of finished exercises count", () => {
      // 265 s are open: room for one more.
      expect(ids(adjusted(specs, state, 7))).not.toContain("same");
      expect(ids(adjusted(specs, state, 7))).toHaveLength(5);
    });

    test("what the session held before stays out, trimmed exercises included; so do bans, guard and phase", () => {
      const trimmed = ids(adjusted(specs, state, 3));
      expect(trimmed).toEqual(["warm", "first", "cool"]);
      const rest = { warm: state.warm!, first: state.first!, cool: state.cool! };
      expect(ids(adjusted(specs, rest, 60, ["core"]))).toEqual(["warm", "first", "power", "same", "strength", "cool"]);
      const barred = specs.map((s): Spec => ({
        ...s,
        ...(s.id === "power" && { ban: { reason: null, date: "2026-12-01" } }),
        ...(s.id === "strength" && { phases: ["build"] }),
      }));
      const history = [done("first", 1, [75], "strength")];
      expect(ids(adjusted(barred, state, 60, [], { history }))).toEqual(["warm", "first", "core", "cool"]);
    });

    test("anchors join until half of main time, finished ones counted", () => {
      const anchors: Spec[] = [
        { id: "a", pattern: "squat", anchor: true, seconds: [110, 110] },
        { id: "b", pattern: "hinge", anchor: true },
        { id: "r", pattern: "lunge" },
        { id: "s", pattern: "carry" },
      ];
      expect(ids(adjusted(anchors, { a: [1, 1] }, 151 / 60))).not.toContain("b");
      expect(ids(adjusted(anchors, { a: [1, 1] }, 300 / 60))).toContain("b");
    });

    test("health already trained counts toward the hold", () => {
      const from = (focus: "goal" | "health"): Spec[] => [
        { id: "finished", pattern: "carry", focus, seconds: [755, 755] },
        { id: "goal", pattern: "squat", priority: 5, seconds: [655, 655] },
        { id: "health", pattern: "hinge", priority: 1, focus: "health", seconds: [655, 655] },
      ];
      // Main time 1600 s, 480 s held; 800 s left hold one of the two.
      expect(ids(adjusted(from("health"), { finished: [1, 1] }, 801 / 60))).toEqual(["finished", "goal"]);
      expect(ids(adjusted(from("goal"), { finished: [1, 1] }, 801 / 60))).toEqual(["finished", "health"]);
    });

    test("time that holds no exercise adds sets to those without a logged set", () => {
      const from: Spec[] = [
        { id: "begun", pattern: "squat", sets: 4 },
        { id: "open", pattern: "hinge", sets: 3 },
      ];
      expect(setsById(adjusted(from, { begun: [1, 2], open: [0, 1] }, 60))).toEqual({ begun: 2, open: 3 });
    });
  });

  test("rows keep their target, load and suggestion; a row from before has neither", () => {
    const input = inputFrom([{ id: "a", pattern: "squat" }, { id: "b", pattern: "hinge" }, { id: "c", pattern: "carry" }], {
      history: [done("a", 2, [160]), done("b", 2, [160])], minutes: 30,
    });
    const row = (exerciseId: string, logged: number): Row =>
      toRow({ exerciseId, slot: "strength", anchor: false, sets: 1, target: 9 }, 0, logged);
    const kept = { weightKg: 12.5, suggestHarder: true };
    const { exercises } = adjust(input, [{ ...row("a", 1), ...kept }, { ...row("b", 0), ...kept }, row("c", 0)], []);
    expect(exercises).toMatchObject([
      { exerciseId: "a", target: 9, ...kept },
      { exerciseId: "b", target: 9, ...kept },
      { exerciseId: "c", target: 9, weightKg: null, suggestHarder: false },
    ]);
  });

  test("a banned exercise leaves unless logged or a cooldown", () => {
    const ban = { reason: "hurts" as const, date: "2026-12-01" };
    const from: Spec[] = [{ id: "a", pattern: "squat", ban }, { ...cooldown, ban }];
    expect(ids(adjusted(from, { cool: [0, 1] }, 60))).toEqual(["cool"]);
    expect(ids(adjusted(from, { a: [0, 1] }, 60))).toEqual([]);
    expect(ids(adjusted(from, { a: [1, 1] }, 60))).toEqual(["a"]);
  });
});

test("adjust holds on the fixture at every point of a session", () => {
  const restSec = new Map(fixture.cycle.prescriptions.map((p) => [p.exerciseId, p.restSec]));
  const anchorsLost: string[] = [];
  for (const seed of [1, 2, 3]) {
    for (const { input } of simulate(fixture, fixedLength(45), seed).slice(0, 12)) {
      const { exercises } = pick(input);
      for (let current = 0; current < exercises.length; current++) {
        // Finished above, one set logged in the current one.
        const rows = exercises.map((e, i) => toRow(e, restSec.get(e.exerciseId)!, i < current ? e.sets : i === current ? 1 : 0));
        const logged = rows.slice(0, current + 1).map((e) => e.exerciseId);
        const kept = new Set([...logged, ...rows.filter((e) => e.slot === "cooldown").map((e) => e.exerciseId)]);
        for (const minutes of [1, 5, 10, 20, 40, 60]) {
          const at = `seed ${seed}, exercise ${current}, ${minutes} min`;
          const session = adjust({ ...input, minutes }, rows, ["pull-up"]);
          expect(adjust(structuredClone({ ...input, minutes }), rows, ["pull-up"]), at).toEqual(session);
          const result = ids(session);
          expect(new Set(result).size, at).toBe(result.length);
          expect(result, at).toEqual(expect.arrayContaining([...kept]));
          const above = rows.slice(0, current + 1).filter((e) => e.slot !== "cooldown").map((e) => e.exerciseId);
          expect(result.slice(0, above.length), at).toEqual(above);
          if (!ids({ exercises }).includes("pull-up")) expect(result, at).not.toContain("pull-up");
          const needed = session.exercises.filter((e) => kept.has(e.exerciseId)).reduce((sum, e) => sum + e.estimatedSeconds, 0);
          expect(session.estimatedSeconds, at).toBeLessThanOrEqual(Math.max(minutes * 60, needed));
          const main = session.exercises.filter((e) => isMain(e) && !logged.includes(e.exerciseId));
          const hadAnchor = rows.some((e) => e.anchor && logged.includes(e.exerciseId));
          if (!hadAnchor && main.length && !main.some((e) => e.anchor)) anchorsLost.push(at);
        }
      }
    }
  }
  expect(anchorsLost).toEqual([]);
});

test("swap gives the same candidates for the same inputs on the fixture", () => {
  const { exercises } = pick(base);
  for (const { exerciseId } of exercises) {
    const candidates = swapCandidates(base, exercises, exerciseId, []);
    expect(candidates.length).toBeGreaterThan(0);
    expect(swapCandidates(structuredClone(base), exercises, exerciseId, [])).toEqual(candidates);
    expect(ids({ exercises }).filter((id) => candidates.some((c) => c.exerciseId === id))).toEqual([]);
  }
});
