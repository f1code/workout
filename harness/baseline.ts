import { estimateSeconds } from "../core/estimate.ts";
import { hash, phaseAt, type PickedExercise, PICKER_VERSION, targetOf } from "../core/picker.ts";
import { SLOTS } from "../core/schema.ts";
import type { Picker } from "./simulate.ts";

/** Random exercises for the phase at full sets. Tier 1 must reject it (PRD §9.1). */
export const pickRandom: Picker = ({ cycle, library, cyclePosition, minutes, seed }) => {
  const phase = phaseAt(cycle, cyclePosition).name;
  const shuffled = cycle.prescriptions
    .filter((p) => p.phases.includes(phase))
    .sort((a, b) => hash(seed, a.exerciseId) - hash(seed, b.exerciseId));

  const exercises: PickedExercise[] = [];
  let estimatedSeconds = 0;
  for (const p of shuffled) {
    const { exerciseId, slot, anchor, sets } = p;
    const target = targetOf(p);
    const cost = estimateSeconds(library.find((e) => e.id === exerciseId)!, p, sets, target);
    if (estimatedSeconds + cost > minutes * 60) continue;
    exercises.push({ exerciseId, slot, anchor, sets, target, estimatedSeconds: cost });
    estimatedSeconds += cost;
  }
  exercises.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
  return { pickerVersion: PICKER_VERSION, phase, exercises, estimatedSeconds };
};
