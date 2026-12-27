import { describe, expect, test } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { pick, type PickedSession, type PickInput } from "../core/picker.ts";
import { CycleFile, isMain, isWeighted } from "../core/schema.ts";
import { pickRandom } from "./baseline.ts";
import { checkSession, type Rule } from "./invariants.ts";
import { fixedLength, type Picker, type Schedule, SCHEDULES, simulate } from "./simulate.ts";

const fixture = CycleFile.parse(windsurfCamp);
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

const withBans = (...ids: string[]): CycleFile => ({
  ...fixture,
  library: fixture.library.map((e) => (ids.includes(e.id) ? { ...e, ban: { reason: null, date: "2027-01-01" } } : e)),
});

const violations = (name: string, schedule: Schedule, picker?: Picker, file = fixture) =>
  SEEDS.flatMap((seed) =>
    simulate(file, schedule, seed, picker).flatMap((simulated, i) =>
      checkSession(simulated).map(({ rule, message }) => ({
        rule,
        text: `${name}, seed ${seed}, session ${i + 1}: ${rule}: ${message}`,
      })),
    ),
  );

const ALL = Object.entries({
  ...SCHEDULES,
  ...Object.fromEntries([17, 18, 19, 120].map((minutes) => [`${minutes} min`, fixedLength(minutes)])),
});

describe("tier 1", () => {
  test.each(ALL)("picker holds on %s", (name, schedule) => {
    expect(violations(name, schedule).map((v) => v.text)).toEqual([]);
  });

  test.each(ALL)("picker holds on %s with an anchor, a rotating exercise and a warmup banned", (name, schedule) => {
    const file = withBans("pull-up", "suitcase-carry", "open-book");
    expect(violations(name, schedule, pick, file).map((v) => v.text)).toEqual([]);
  });

  test.each(ALL)("same inputs give the same session on %s", (name, schedule) => {
    for (const seed of SEEDS) {
      simulate(fixture, schedule, seed).forEach(({ input, session }, i) => {
        expect(pick(input), `${name}, seed ${seed}, session ${i + 1}`).toEqual(session);
      });
    }
  });

  test.each(ALL)("three reshuffles in a row hold on %s", (name, schedule) => {
    const broken = SEEDS.flatMap((seed) =>
      simulate(fixture, schedule, seed).flatMap(({ input, session }, i) => {
        const shown: string[][] = [];
        let latest = session;
        return [1, 2, 3].flatMap((n) => {
          const at = `${name}, seed ${seed}, session ${i + 1}, reshuffle ${n}`;
          shown.push(latest.exercises.filter(isMain).map((e) => e.exerciseId));
          const reshuffle = { ...input, seed: input.seed + n * 1_000_000, shown: [...shown] };
          latest = pick(reshuffle);
          expect(pick(reshuffle), at).toEqual(latest);
          return checkSession({ input: reshuffle, session: latest }).map(
            ({ rule, message }) => `${at}: ${rule}: ${message}`,
          );
        });
      }),
    );
    expect(broken).toEqual([]);
  });

  // 120 min holds nearly the whole phase, anchors included.
  test.each(ALL.filter(([name]) => name !== "120 min"))("random baseline leaves out anchors on %s", (name, schedule) => {
    expect(violations(name, schedule, pickRandom).map((v) => v.rule)).toContain("anchor-missing");
  });
});

describe("simulate", () => {
  const sessions = simulate(fixture, SCHEDULES.erratic!, 1);

  test("follows the schedule on a fake clock", () => {
    expect(sessions.slice(0, 4).map(({ input }) => input.minutes)).toEqual([60, 20, 60, 20]);
    const days = sessions.slice(1, 4).map(({ input }, i) => (input.now - sessions[i]!.input.now) / 86_400_000);
    expect(days).toEqual([10, 1, 10]);
  });

  test("logs every set at target and ends once trained minutes reach the cycle total", () => {
    let position = 0;
    sessions.forEach(({ input, session }, i) => {
      expect(input.cyclePosition).toBeCloseTo(position);
      expect(input.cyclePosition).toBeLessThan(fixture.cycle.totalMinutes);
      expect(input.history).toHaveLength(i);
      const logged = sessions[i + 1]?.input.history.at(-1)!.exercises;
      if (logged) {
        expect(logged.map((e) => e.sets.map((s) => s.value))).toEqual(session.exercises.map((e) => Array(e.sets).fill(e.target)));
        session.exercises.forEach(({ exerciseId, weightKg }, j) => {
          const { measure, equipment } = fixture.library.find((e) => e.id === exerciseId)!;
          const lightest = equipment.includes("bands") ? 10 : 2;
          const expected = weightKg ?? (isWeighted(measure) ? lightest : null);
          expect(new Set(logged[j]!.sets.map((s) => s.weightKg))).toEqual(new Set([expected]));
        });
      }
      position += session.estimatedSeconds / 60;
    });
    expect(position).toBeGreaterThanOrEqual(fixture.cycle.totalMinutes);
  });

  test("a session that trains nothing stops the run", () => {
    const empty: Picker = (input) => ({ ...pick(input), exercises: [] });
    expect(() => simulate(fixture, SCHEDULES.daily!, 1, empty)).toThrow("trains nothing");
  });
});

describe("checkSession", () => {
  const input: PickInput = { ...fixture, history: [], cyclePosition: 0, minutes: 45, now: Date.UTC(2027, 0, 1), seed: 1 };
  const session = pick(input);
  type Exercises = PickedSession["exercises"];

  const rules = (changes: Partial<PickedSession>, inputChanges: Partial<PickInput> = {}) =>
    checkSession({ input: { ...input, ...inputChanges }, session: { ...session, ...changes } }).map((v) => v.rule);
  const withExercises = (exercises: Exercises, inputChanges?: Partial<PickInput>) =>
    rules({ exercises, estimatedSeconds: exercises.reduce((sum, e) => sum + e.estimatedSeconds, 0) }, inputChanges);
  const mapFirst = (change: Partial<Exercises[number]>) =>
    session.exercises.map((e, i) => (i === 0 ? { ...e, ...change } : e));
  const anchor = session.exercises.find((e) => e.anchor)!;
  const first = fixture.cycle.prescriptions.find((p) => p.exerciseId === session.exercises[0]!.exerciseId)!;
  const heavy = session.exercises.find((e) => e.slot === "strength")!;
  const trainedHeavy = (hoursAgo: number) => ({
    history: [{
      startedAt: input.now - hoursAgo * 3_600_000,
      exercises: [{ exerciseId: heavy.exerciseId, slot: heavy.slot, sets: [{ value: heavy.target, weightKg: null }] }],
    }],
  });
  const later = fixture.cycle.prescriptions.find((p) => !p.phases.includes("base"))!;

  test("accepts the picker's session", () => expect(rules({})).toEqual([]));

  test.each<[string, Rule, () => Rule[]]>([
    ["over budget", "fill", () => rules({}, { minutes: 30 })],
    ["under 85% of budget", "fill", () => rules({}, { minutes: 60 })],
    ["wrong sum", "estimate", () => rules({ estimatedSeconds: session.estimatedSeconds - 1 })],
    ["wrong exercise estimate", "estimate", () => withExercises(mapFirst({ estimatedSeconds: 1 }))],
    ["wrong slot", "mislabeled", () => withExercises(mapFirst({ slot: "power" }))],
    ["wrong anchor flag", "mislabeled", () => withExercises(mapFirst({ anchor: true }))],
    ["slots reversed", "slot-order", () => withExercises(session.exercises.toReversed())],
    ["no warmup", "slot-order", () => withExercises(session.exercises.filter((e) => e.slot !== "warmup"))],
    ["no cooldown", "slot-order", () => withExercises(session.exercises.filter((e) => e.slot !== "cooldown"))],
    ["repeated exercise", "duplicate", () => withExercises([session.exercises[0]!, ...session.exercises])],
    ["below minSets", "sets", () => withExercises(mapFirst({ sets: first.minSets - 1 }))],
    ["above sets", "sets", () => withExercises(mapFirst({ sets: first.sets + 1 }))],
    ["phase of another position", "phase", () => rules({ phase: "build" })],
    ["exercise of another phase", "prescribed", () => withExercises(mapFirst({ exerciseId: later.exerciseId }))],
    ["exercise without prescription", "prescribed", () => withExercises(mapFirst({ exerciseId: "unknown" }))],
    ["banned exercise", "banned", () => rules({}, { library: withBans(first.exerciseId).library })],
    ["pattern trained 35 h ago", "recovery", () => rules({}, trainedHeavy(35))],
    ["no anchor", "anchor-missing", () => withExercises(session.exercises.filter((e) => !e.anchor))],
    ["anchors past half of main time plus one", "anchor-time", () =>
      withExercises(session.exercises.map((e) => ({ ...e, anchor: true })))],
    ["reshuffle without a new main exercise", "reshuffle", () =>
      rules({}, { shown: [session.exercises.filter(isMain).map((e) => e.exerciseId)] })],
  ])("%s breaks %s", (_, rule, broken) => {
    expect(broken()).toContain(rule);
  });

  test("a pattern trained 36 h ago is free again", () => expect(rules({}, trainedHeavy(36))).toEqual([]));

  describe("small pools", () => {
    const kept = new Set(session.exercises.map((e) => e.exerciseId));
    const pool = { ...fixture.cycle, prescriptions: fixture.cycle.prescriptions.filter((p) => kept.has(p.exerciseId)) };
    const whole = pick({ ...input, cycle: pool, minutes: 120 }).exercises;

    test("waive the fill floor once every main exercise runs at full sets", () => {
      expect(whole).toHaveLength(kept.size);
      expect(withExercises(whole, { cycle: pool, minutes: 120 })).toEqual([]);
      const full = whole.find((e) => e.exerciseId === anchor.exerciseId)!;
      const perSet = (full.estimatedSeconds - 45) / full.sets;
      const short = whole.map((e) => (e.exerciseId === anchor.exerciseId ? { ...e, sets: e.sets - 1, estimatedSeconds: e.estimatedSeconds - perSet } : e));
      expect(withExercises(short, { cycle: pool, minutes: 120 })).toEqual(["fill"]);
      const without = (dropped: Exercises[number]) =>
        withExercises(whole.filter((e) => e !== dropped), { cycle: pool, minutes: 120 });
      expect(without(full)).toEqual(["fill"]);
      expect(without(whole.filter((e) => e.slot === "warmup")[1]!)).toEqual([]);
    });

    test("need no banned or recovering exercise", () => {
      const strength = pool.prescriptions.filter((p) => p.slot === "strength").map((p) => p.exerciseId);
      const rest = whole.filter((e) => !strength.includes(e.exerciseId));
      const lately = { startedAt: input.now, exercises: strength.map((exerciseId) => ({ exerciseId, slot: "strength" as const, sets: [{ value: 1, weightKg: null }] })) };
      expect(withExercises(rest, { cycle: pool, minutes: 120 })).toContain("fill");
      expect(withExercises(rest, { cycle: pool, minutes: 120, history: [lately] })).toEqual([]);
      expect(withExercises(rest, { cycle: pool, minutes: 120, library: withBans(...strength).library })).toEqual([]);
    });

    test("need no anchor where none fits", () => {
      const long = { ...fixture.cycle, prescriptions: fixture.cycle.prescriptions.map((p) => (p.anchor ? { ...p, restSec: 3600 } : p)) };
      expect(rules(pick({ ...input, cycle: long }), { cycle: long })).toEqual([]);
    });
  });
});
