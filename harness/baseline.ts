import { estimateSeconds } from "../core/estimate.ts";
import { hash, phaseAt, type PickedExercise, PICKER_VERSION } from "../core/picker.ts";
import { nextTarget } from "../core/progression.ts";
import { SLOTS } from "../core/schema.ts";
import type { Picker } from "./simulate.ts";

/** Random exercises for the phase at full sets. Tier 1 must reject it (PRD §9.1). */
export const pickRandom: Picker = ({ cycle, library, profile, history, cyclePosition, minutes, now, seed }) => {
  const phase = phaseAt(cycle, cyclePosition).name;
  const shuffled = cycle.prescriptions
    .filter((p) => p.phases.includes(phase))
    .sort((a, b) => hash(seed, a.exerciseId) - hash(seed, b.exerciseId));

  const exercises: PickedExercise[] = [];
  let estimatedSeconds = 0;
  for (const p of shuffled) {
    const { exerciseId, slot, anchor, sets } = p;
    const exercise = library.find((e) => e.id === exerciseId)!;
    const next = nextTarget({ exercise, prescription: p, equipment: profile.equipment, history, now });
    const cost = estimateSeconds(exercise, p, sets, next.target);
    if (estimatedSeconds + cost > minutes * 60) continue;
    exercises.push({ exerciseId, slot, anchor, sets, ...next, estimatedSeconds: cost });
    estimatedSeconds += cost;
  }
  exercises.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
  return { pickerVersion: PICKER_VERSION, phase, exercises, estimatedSeconds };
};
