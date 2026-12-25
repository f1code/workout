import type { Exercise, Prescription } from "./schema.ts";

const SECONDS_PER_REP = 3;
const SETUP_SECONDS = 45;

/** `target` counts reps or seconds, by the exercise's `measure`. */
export function estimateSeconds(
  { measure, perSide }: Pick<Exercise, "measure" | "perSide">,
  { restSec }: Pick<Prescription, "restSec">,
  sets: number,
  target: number,
): number {
  const work = target * (measure === "duration" ? 1 : SECONDS_PER_REP) * (perSide ? 2 : 1);
  return sets * (work + restSec) + SETUP_SECONDS;
}
