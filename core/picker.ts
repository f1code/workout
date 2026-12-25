import { estimateSeconds, type LoggedExercise } from "./estimate.ts";
import { type Cycle, type Exercise, isMain, type Phase, type Prescription, SLOTS } from "./schema.ts";

export const PICKER_VERSION = 1;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Tunable, PRD §12.
const ANCHOR_SHARE = 0.5;
const RECOVERY_MS = 36 * HOUR_MS;
const HEALTH_SHARE = 0.3;
const HEALTH_HOLD_MAIN_SECONDS = 25 * 60;
const FAVORITE_FACTOR = 2;
const NEVER_DONE_STALENESS = 14;
const SHORT_MAIN_SECONDS = 15 * 60;

/**
 * `startedAt`: epoch milliseconds.
 * The log carries `slot`: the current cycle may have moved or dropped the exercise.
 */
export type HistorySession = {
  startedAt: number;
  exercises: (LoggedExercise & Pick<Prescription, "slot">)[];
};

export type PickInput = {
  cycle: Cycle;
  library: Exercise[];
  history: HistorySession[];
  /** Minutes. */
  cyclePosition: number;
  /** At least 15 (PRD T1). */
  minutes: number;
  /** Epoch milliseconds. */
  now: number;
  seed: number;
};

export type PickedExercise = {
  exerciseId: string;
  slot: Prescription["slot"];
  anchor: boolean;
  sets: number;
  /** Reps or seconds, by the exercise's `measure`. */
  target: number;
  estimatedSeconds: number;
};

export type PickedSession = {
  pickerVersion: number;
  phase: Phase["name"];
  exercises: PickedExercise[];
  estimatedSeconds: number;
};

type Choice = { p: Prescription; sets: number };

/** PRD §7. */
export function pick({ cycle, library, history, cyclePosition, minutes, now, seed }: PickInput): PickedSession {
  const phase = phaseAt(cycle, cyclePosition);
  const byId = new Map(library.map((e) => [e.id, e]));
  const pattern = (p: Prescription) => byId.get(p.exerciseId)!.pattern;
  const recovering = recoveringPatterns(history, byId, now);
  const candidates = cycle.prescriptions.filter(
    (p) =>
      p.phases.includes(phase.name) &&
      !byId.get(p.exerciseId)!.ban &&
      !(isGuarded(p.slot) && recovering.has(pattern(p))),
  );

  const cost = (p: Prescription, sets: number) =>
    estimateSeconds(byId.get(p.exerciseId)!, p, sets, targetOf(p));
  const time = (choices: Choice[]) => choices.reduce((sum, { p, sets }) => sum + cost(p, sets), 0);
  const setsThatFit = (p: Prescription, room: number) => [p.sets, p.minSets].find((sets) => cost(p, sets) <= room);

  const lastDone = lastDoneTimes(history);
  const doneAt = (p: Prescription) => lastDone.get(p.exerciseId) ?? 0;
  const score = (p: Prescription) => {
    const last = lastDone.get(p.exerciseId);
    const staleness = last === undefined ? NEVER_DONE_STALENESS : Math.max(1, (now - last) / DAY_MS);
    const favorite = byId.get(p.exerciseId)!.favorite ? FAVORITE_FACTOR : 1;
    return p.priority * favorite * staleness * (phase.slotWeights[p.slot] ?? 1);
  };
  const byHash = (a: Prescription, b: Prescription) => hash(seed, a.exerciseId) - hash(seed, b.exerciseId);
  const byScore = (a: Prescription, b: Prescription) => score(b) - score(a) || byHash(a, b);

  const budget = minutes * 60;
  const warmupTime = Math.max(budget * 0.1, 3 * 60);
  const cooldownTime = Math.max(budget * 0.05, 2 * 60);
  const mainTime = budget - warmupTime - cooldownTime;

  const anchors: Choice[] = [];
  const anchorQueue = candidates
    .filter((p) => isMain(p) && p.anchor)
    .sort((a, b) => doneAt(a) - doneAt(b) || byHash(a, b));
  for (const p of anchorQueue) {
    if (time(anchors) >= mainTime * ANCHOR_SHARE) break;
    const room = mainTime - time(anchors);
    const sets = setsThatFit(mainTime < SHORT_MAIN_SECONDS ? { ...p, sets: p.minSets } : p, room);
    if (sets) anchors.push({ p, sets });
  }

  const rotating: Choice[] = [];
  const pool = candidates.filter((p) => isMain(p) && !p.anchor).sort(byScore);
  const goesFirst = (p: Prescription) => p.source === "requested" && !lastDone.has(p.exerciseId);
  const addRotating = (room: number, healthTarget: number) => {
    for (;;) {
      const main = [...anchors, ...rotating];
      const owed = Math.max(0, healthTarget - time(main.filter(({ p }) => p.focus === "health")));
      const setsFor = (p: Prescription) =>
        setsThatFit(p, p.focus === "health" || goesFirst(p) ? room : room - owed);
      const used = main.map(({ p }) => pattern(p));
      const uses = (p: Prescription) => (goesFirst(p) ? -1 : used.filter((u) => u === pattern(p)).length);
      const [next] = pool
        .filter((p) => !rotating.some((r) => r.p === p) && setsFor(p))
        .sort((a, b) => uses(a) - uses(b));
      if (!next) return;
      const sets = setsFor(next)!;
      rotating.push({ p: next, sets });
      room -= cost(next, sets);
    }
  };
  addRotating(mainTime - time(anchors), mainTime >= HEALTH_HOLD_MAIN_SECONDS ? mainTime * HEALTH_SHARE : 0);

  const mainPatterns = new Set([...anchors, ...rotating].map(({ p }) => pattern(p)));
  const fillReserve = (slot: Prescription["slot"], room: number) => {
    const choices: Choice[] = [];
    const queue = candidates
      .filter((p) => p.slot === slot)
      .sort((a, b) => Number(mainPatterns.has(pattern(b))) - Number(mainPatterns.has(pattern(a))) || byScore(a, b));
    for (const p of queue) {
      const sets = setsThatFit(p, room - time(choices));
      if (sets) choices.push({ p, sets });
    }
    return choices;
  };
  const warmups = fillReserve("warmup", warmupTime);
  const cooldowns = fillReserve("cooldown", cooldownTime);

  const leftover = () => budget - time([...warmups, ...anchors, ...rotating, ...cooldowns]);
  addRotating(leftover(), 0);
  const anchorsWithinCap = () =>
    time(anchors) - Math.max(0, ...anchors.map((a) => time([a]))) <= mainTime * ANCHOR_SHARE;
  for (const choice of [...anchors, ...rotating]) {
    while (choice.sets < choice.p.sets) {
      choice.sets++;
      if (leftover() < 0 || !anchorsWithinCap()) {
        choice.sets--;
        break;
      }
    }
  }

  const exercises = [...warmups, ...anchors, ...rotating, ...cooldowns]
    .sort(
      (a, b) =>
        SLOTS.indexOf(a.p.slot) - SLOTS.indexOf(b.p.slot) ||
        Number(b.p.anchor) - Number(a.p.anchor) ||
        byScore(a.p, b.p),
    )
    .map(({ p, sets }) => ({
      exerciseId: p.exerciseId,
      slot: p.slot,
      anchor: p.anchor,
      sets,
      target: targetOf(p),
      estimatedSeconds: cost(p, sets),
    }));
  return {
    pickerVersion: PICKER_VERSION,
    phase: phase.name,
    exercises,
    estimatedSeconds: budget - leftover(),
  };
}

export function phaseAt({ phases, totalMinutes }: Pick<Cycle, "phases" | "totalMinutes">, position: number): Phase {
  // Fractional minutes plus jump credit can sum to just under the boundary.
  const index = Math.floor((position * phases.length) / totalMinutes + 1e-9);
  return phases[Math.min(index, phases.length - 1)]!;
}

/** Bottom of the range until progression sets targets (§6.10). */
export function targetOf({ reps, seconds }: Prescription): number {
  return (reps ?? seconds)![0];
}

function lastDoneTimes(history: HistorySession[]): Map<string, number> {
  const last = new Map<string, number>();
  for (const { startedAt, exercises } of history) {
    for (const { exerciseId, sets } of exercises) {
      if (sets.length) last.set(exerciseId, Math.max(startedAt, last.get(exerciseId) ?? startedAt));
    }
  }
  return last;
}

const isGuarded = (slot: Prescription["slot"]) => slot === "strength" || slot === "power";

function recoveringPatterns(
  history: HistorySession[],
  library: Map<string, Exercise>,
  now: number,
): Set<Exercise["pattern"]> {
  return new Set(
    history
      .filter(({ startedAt }) => now - startedAt < RECOVERY_MS)
      .flatMap(({ exercises }) => exercises)
      .filter(({ slot, sets }) => isGuarded(slot) && sets.length)
      .map(({ exerciseId }) => library.get(exerciseId)!.pattern),
  );
}

/** FNV-1a, then a mixing step: FNV alone barely spreads the last characters. */
export function hash(seed: number, id: string): number {
  let h = 0x811c9dc5;
  for (const char of `${seed}:${id}`) h = Math.imul(h ^ char.charCodeAt(0), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
