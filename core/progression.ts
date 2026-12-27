import { type Exercise, isTimed, isWeighted, type LoggedSet, type Prescription, type Profile, rangeOf } from "./schema.ts";

const GAP_MS = 14 * 24 * 60 * 60 * 1000;
const REPS_PAST_TOP = 5;

type Range = [number, number];

/** A finished session, of any cycle. */
export type LoggedSession = {
  /** Epoch milliseconds. */
  startedAt: number;
  /** `range`: the one the sets were logged under; absent = the current one. */
  exercises: { exerciseId: string; sets: LoggedSet[]; range?: Range }[];
};

export type ProgressionInput = {
  exercise: Exercise;
  prescription: Prescription;
  equipment: Profile["equipment"];
  /** In any order. */
  history: LoggedSession[];
  /** Epoch milliseconds. */
  now: number;
};

export type NextTarget = {
  /** Reps or seconds, by the exercise's `measure`. */
  target: number;
  /** null: no load, or the user enters it (PRD L15). */
  weightKg: number | null;
  suggestHarder: boolean;
};

/** PRD §6.10. The first rule that matches wins. */
export function nextTarget({ exercise, prescription, equipment, history, now }: ProgressionInput): NextTarget {
  const range = rangeOf(prescription);
  const [bottom, top] = range;
  const inRange = (value: number) => Math.min(Math.max(value, bottom), top);
  const next = (target: number, weightKg: number | null, suggest = false): NextTarget => ({
    target,
    weightKg,
    suggestHarder: suggest && exercise.harderVariant !== null,
  });

  const [last, previous] = exposuresOf(exercise.id, history, range);
  if (!last) return next(bottom, null);
  const afterGap = hasGap(history, last.startedAt, now);

  const timed = isTimed(exercise.measure);
  const raised = (low: number) => inRange(low + (timed ? Math.max(5, Math.round(low / 20)) : 1));

  if (!isWeighted(exercise.measure)) {
    const low = lowest(last.sets);
    if (afterGap) return next(inRange(Math.floor(less10Percent(low))), null);
    return next(raised(low), null, low >= top);
  }

  const { load, low } = atCountingLoad(last);
  const loads = loadsFor(exercise, equipment);
  const drop = () => next(bottom, load && lowerLoad(load, loads));
  const rangeChanged = last.range[0] !== bottom || last.range[1] !== top;

  if (afterGap) {
    const value = Math.floor(less10Percent(low));
    return rangeChanged || value < bottom ? drop() : next(Math.min(value, top), load);
  }
  if (rangeChanged) return next(bottom, load);

  if (previous && low < bottom && atCountingLoad(previous).low < previous.range[0]) return drop();

  if (load !== null && last.sets.every((s) => s.weightKg === load && s.value >= top)) {
    if (!loads.length) return next(top, load);
    const heavier = loads.find((kg) => kg > load);
    if (heavier !== undefined) return next(bottom, heavier);
    if (timed) return next(top, load, true);
    return next(Math.min(low + 1, top + REPS_PAST_TOP), load, low >= top + REPS_PAST_TOP);
  }
  return next(raised(low), load);
}

type Exposure = { startedAt: number; sets: LoggedSet[]; range: Range };

/** Latest first. */
function exposuresOf(exerciseId: string, history: LoggedSession[], currentRange: Range): Exposure[] {
  return history
    .flatMap(({ startedAt, exercises }) =>
      exercises
        .filter((e) => e.exerciseId === exerciseId && e.sets.length)
        .map(({ sets, range = currentRange }) => ({ startedAt, sets, range })),
    )
    .sort((a, b) => b.startedAt - a.startedAt);
}

function hasGap(history: LoggedSession[], since: number, now: number): boolean {
  const times = [...history.map((s) => s.startedAt).filter((t) => t >= since).sort((a, b) => a - b), now];
  return times.some((t, i) => i > 0 && t - times[i - 1]! >= GAP_MS);
}

/** The heaviest load that reached the bottom of the range: a try at a heavier one does not count. */
function atCountingLoad({ sets, range: [bottom] }: Exposure): { load: number | null; low: number } {
  const weighted = sets.filter((s) => s.weightKg !== null);
  if (!weighted.length) return { load: null, low: lowest(sets) };
  const reached = weighted.filter((s) => s.value >= bottom);
  const load = Math.max(...(reached.length ? reached : weighted).map((s) => s.weightKg!));
  return { load, low: lowest(weighted.filter((s) => s.weightKg === load)) };
}

/** Empty unless exactly one item has loads: a profile edit can break what lint checked. */
export function loadsFor(exercise: Exercise, equipment: Profile["equipment"]): number[] {
  const loaded = equipment.filter(({ name, loads }) => loads.length && exercise.equipment.includes(name));
  return loaded.length === 1 ? loaded[0]!.loads : [];
}

function lowerLoad(load: number, loads: number[]): number {
  return loads.findLast((kg) => kg <= less10Percent(load)) ?? Math.min(load, loads[0] ?? load);
}

const lowest = (sets: LoggedSet[]) => Math.min(...sets.map((s) => s.value));
// `x * 0.9` can miss a whole number by a rounding error.
const less10Percent = (x: number) => (x * 9) / 10;
