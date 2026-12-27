import { type Exercise, isTimed, type Prescription } from "./schema.ts";

export const SECONDS_PER_REP = 3;
export const SETUP_SECONDS = 45;

/** `target` counts reps or seconds, by the exercise's `measure`. */
export function estimateSeconds(
  { measure, perSide }: Pick<Exercise, "measure" | "perSide">,
  { restSec }: Pick<Prescription, "restSec">,
  sets: number,
  target: number,
): number {
  const work = target * (isTimed(measure) ? 1 : SECONDS_PER_REP) * (perSide ? 2 : 1);
  return sets * (work + restSec) + SETUP_SECONDS;
}

/** Time the open sets still need: `sets` counts all, `logged` those done. The first set carries the setup. */
export function openSeconds(
  exercise: Pick<Exercise, "measure" | "perSide">,
  prescription: Pick<Prescription, "restSec">,
  sets: number,
  logged: number,
  target: number,
): number {
  const estimate = (count: number) => (count ? estimateSeconds(exercise, prescription, count, target) : 0);
  return estimate(sets) - estimate(logged);
}

/** `sets`: actual reps or seconds of each logged set. */
export type LoggedExercise = { exerciseId: string; sets: number[] };

/** The log carries `restSec`: a revision may have dropped the prescription since. */
export function trainedMinutes(logged: (LoggedExercise & Pick<Prescription, "restSec">)[], library: Exercise[]): number {
  let seconds = 0;
  for (const { exerciseId, restSec, sets } of logged) {
    if (!sets.length) continue;
    const exercise = library.find((e) => e.id === exerciseId)!;
    // The estimate is linear in the target, so the mean stands in for uneven sets.
    const mean = sets.reduce((a, b) => a + b) / sets.length;
    seconds += estimateSeconds(exercise, { restSec }, sets.length, mean);
  }
  return seconds / 60;
}

/** In minutes. `jumpCredit`: minutes credited by "Jump to next phase". */
export function cyclePosition(sessionMinutes: number[], jumpCredit: number): number {
  return sessionMinutes.reduce((a, b) => a + b, jumpCredit);
}
