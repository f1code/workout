import { estimateSeconds } from "../core/estimate.ts";
import { phaseAt, targetOf } from "../core/picker.ts";
import { isMain, type Prescription, SLOTS } from "../core/schema.ts";
import type { SimulatedSession } from "./simulate.ts";

export type Rule =
  | "fill"
  | "estimate"
  | "slot-order"
  | "duplicate"
  | "sets"
  | "phase"
  | "prescribed"
  | "mislabeled"
  | "anchor-missing"
  | "anchor-time";

export type Violation = { rule: Rule; message: string };

/** Tier 1, PRD §9.2. */
export function checkSession({ input, session }: SimulatedSession): Violation[] {
  const violations: Violation[] = [];
  const report = (rule: Rule, message: string) => violations.push({ rule, message });

  const { cycle, library, minutes } = input;
  const cost = (p: Prescription, sets: number, target: number) =>
    estimateSeconds(library.find((e) => e.id === p.exerciseId)!, p, sets, target);
  const { exercises, estimatedSeconds } = session;
  const phase = phaseAt(cycle, input.cyclePosition).name;
  const prescribed = new Map(
    cycle.prescriptions.filter((p) => p.phases.includes(phase)).map((p) => [p.exerciseId, p]),
  );

  const budget = minutes * 60;
  const mainTime = budget - Math.max(budget * 0.1, 180) - Math.max(budget * 0.05, 120);

  if (session.phase !== phase) {
    report("phase", `${session.phase} at position ${input.cyclePosition}, which is in ${phase}`);
  }

  const setsById = new Map<string, number>();
  for (const { exerciseId, slot, anchor, sets, target, estimatedSeconds: seconds } of exercises) {
    if (setsById.has(exerciseId)) report("duplicate", `${exerciseId} appears twice`);
    setsById.set(exerciseId, sets);
    const p = prescribed.get(exerciseId);
    if (!p) {
      report("prescribed", `${exerciseId} is not prescribed for ${phase}`);
      continue;
    }
    if (sets < p.minSets || sets > p.sets) {
      report("sets", `${exerciseId} has ${sets} sets, outside ${p.minSets}–${p.sets}`);
    }
    if (slot !== p.slot || anchor !== p.anchor) {
      report("mislabeled", `${exerciseId} has slot ${slot}, anchor ${anchor}; prescribed ${p.slot}, ${p.anchor}`);
    }
    const expected = cost(p, sets, target);
    if (seconds !== expected) report("estimate", `${exerciseId} says ${seconds} s, its sets take ${expected} s`);
  }

  const sum = exercises.reduce((total, e) => total + e.estimatedSeconds, 0);
  if (estimatedSeconds !== sum) report("estimate", `session says ${estimatedSeconds} s, its exercises ${sum} s`);
  const exhausted = [...prescribed.values()].every((p) => setsById.get(p.exerciseId) === p.sets);
  if (estimatedSeconds > budget || (estimatedSeconds < budget * 0.85 && !exhausted)) {
    report("fill", `${estimatedSeconds} s is ${((100 * estimatedSeconds) / budget).toFixed(1)}% of ${budget} s`);
  }

  const slots = exercises.map((e) => e.slot);
  const ordered = slots.every((slot, i) => i === 0 || SLOTS.indexOf(slots[i - 1]!) <= SLOTS.indexOf(slot));
  if (!ordered || slots[0] !== "warmup" || slots.at(-1) !== "cooldown") report("slot-order", slots.join(", "));

  const anchorTimes = exercises.filter((e) => e.anchor).map((e) => e.estimatedSeconds);
  const fits = (p: Prescription) => cost(p, p.minSets, targetOf(p)) <= mainTime;
  if (!anchorTimes.length && [...prescribed.values()].some((p) => isMain(p) && p.anchor && fits(p))) {
    report("anchor-missing", "no anchor, though one fits");
  }
  const anchorTime = anchorTimes.reduce((a, b) => a + b, 0);
  const cap = mainTime / 2 + Math.max(0, ...anchorTimes);
  if (anchorTime > cap) report("anchor-time", `anchors take ${anchorTime} s, over ${cap} s`);

  return violations;
}
