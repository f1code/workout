import type { Proposal } from "../generate.ts";
import { CycleFile, type Exercise } from "../schema.ts";
import windsurfCamp from "./windsurf-camp.json" with { type: "json" };

const { cycle } = CycleFile.parse(windsurfCamp);

export const asNew = ({ videoUrl, favorite, ban, ...e }: Exercise) => e;

/** The windsurf camp cycle as the model would propose it. `exercises`: the ones it adds. */
export function proposalOf(exercises: Exercise[]): Proposal {
  const [base, build, peak] = cycle.phases.map(({ slotWeights }) => ({ slotWeights }));
  return {
    exercises: exercises.map(asNew),
    phases: { base, build, peak },
    prescriptions: cycle.prescriptions.map(({ reps, seconds, anchorByUser, source, replaces, ...p }) => {
      const [low, high] = (reps ?? seconds)!;
      return { ...p, low, high };
    }),
  } as Proposal;
}
