import { estimateSeconds } from "../core/estimate.ts";
import { phaseAt } from "../core/picker.ts";
import { nextTarget } from "../core/progression.ts";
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
  | "banned"
  | "recovery"
  | "mislabeled"
  | "anchor-missing"
  | "anchor-time"
  | "reshuffle";

export type Violation = { rule: Rule; message: string };

/** Tier 1, PRD §9.2. */
export function checkSession({ input, session }: SimulatedSession): Violation[] {
  const violations: Violation[] = [];
  const report = (rule: Rule, message: string) => violations.push({ rule, message });

  const { cycle, library, profile, history, minutes, now } = input;
  const exercise = (id: string) => library.find((e) => e.id === id)!;
  const cost = (p: Prescription, sets: number, target: number) =>
    estimateSeconds(exercise(p.exerciseId), p, sets, target);
  const minCost = (p: Prescription) => {
    const { target } = nextTarget({
      exercise: exercise(p.exerciseId), prescription: p, equipment: profile.equipment, history, now,
    });
    return cost(p, p.minSets, target);
  };
  const { exercises, estimatedSeconds } = session;
  const phase = phaseAt(cycle, input.cyclePosition).name;
  const prescribed = new Map(
    cycle.prescriptions.filter((p) => p.phases.includes(phase)).map((p) => [p.exerciseId, p]),
  );

  const heavy = ({ slot }: Pick<Prescription, "slot">) => slot === "strength" || slot === "power";
  const trainedLately = new Set(
    history
      .filter(({ startedAt }) => now - startedAt < 36 * 60 * 60 * 1000)
      .flatMap(({ exercises: logged }) => logged.filter((e) => heavy(e) && e.sets.length))
      .map((e) => exercise(e.exerciseId).pattern),
  );
  const banned = (p: Prescription) => exercise(p.exerciseId).ban !== null;
  const recovering = (p: Prescription) => heavy(p) && trainedLately.has(exercise(p.exerciseId).pattern);
  const allowedMain = [...prescribed.values()].filter((p) => isMain(p) && !banned(p) && !recovering(p));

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
    if (banned(p)) report("banned", `${exerciseId} is banned`);
    if (recovering(p)) report("recovery", `${exerciseId}: its pattern was trained under 36 h ago`);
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
  const exhausted = allowedMain.every((p) => setsById.get(p.exerciseId) === p.sets);
  if (estimatedSeconds > budget || (estimatedSeconds < budget * 0.85 && !exhausted)) {
    report("fill", `${estimatedSeconds} s is ${((100 * estimatedSeconds) / budget).toFixed(1)}% of ${budget} s`);
  }

  const slots = exercises.map((e) => e.slot);
  const ordered = slots.every((slot, i) => i === 0 || SLOTS.indexOf(slots[i - 1]!) <= SLOTS.indexOf(slot));
  if (!ordered || slots[0] !== "warmup" || slots.at(-1) !== "cooldown") report("slot-order", slots.join(", "));

  const anchorTimes = exercises.filter((e) => e.anchor).map((e) => e.estimatedSeconds);
  if (!anchorTimes.length && allowedMain.some((p) => p.anchor && minCost(p) <= mainTime)) {
    report("anchor-missing", "no anchor, though one fits");
  }
  const anchorTime = anchorTimes.reduce((a, b) => a + b, 0);
  const cap = mainTime / 2 + Math.max(0, ...anchorTimes);
  if (anchorTime > cap) report("anchor-time", `anchors take ${anchorTime} s, over ${cap} s`);

  const last = input.shown?.at(-1);
  if (last && exercises.every((e) => !isMain(e) || last.includes(e.exerciseId))) {
    const missed = allowedMain.find(
      (p) => !last.includes(p.exerciseId) && minCost(p) <= mainTime - (p.anchor ? 0 : anchorTime),
    );
    if (missed) report("reshuffle", `no new main exercise, though ${missed.exerciseId} fits`);
  }

  return violations;
}
