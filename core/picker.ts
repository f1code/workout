import { estimateSeconds, openSeconds } from "./estimate.ts";
import { type LoggedSession, type NextTarget, nextTarget } from "./progression.ts";
import {
  type Cycle, type Exercise, isMain, type Phase, type Prescription, type Profile, type Session, SLOTS,
} from "./schema.ts";

export const PICKER_VERSION = 2;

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
const FILL_SHARE = 0.85;

/**
 * `startedAt`: epoch milliseconds.
 * The log carries `slot`: the current cycle may have moved or dropped the exercise.
 */
export type HistorySession = {
  startedAt: number;
  exercises: (LoggedSession["exercises"][number] & Pick<Prescription, "slot">)[];
};

export type PickInput = {
  cycle: Cycle;
  library: Exercise[];
  profile: Pick<Profile, "equipment">;
  history: HistorySession[];
  /** Minutes. */
  cyclePosition: number;
  /** At least 15 (PRD T1); mid-session the minutes left, which may be fewer. */
  minutes: number;
  /** Epoch milliseconds. */
  now: number;
  seed: number;
  /** Reshuffle: the main picks of each proposal shown since setup opened, latest last. */
  shown?: string[][];
};

export type PickedExercise = NextTarget & {
  exerciseId: string;
  slot: Prescription["slot"];
  anchor: boolean;
  sets: number;
  estimatedSeconds: number;
};

export type PickedSession = {
  pickerVersion: number;
  phase: Phase["name"];
  exercises: PickedExercise[];
  estimatedSeconds: number;
};

type Role = Pick<
  Prescription,
  "exerciseId" | "slot" | "anchor" | "focus" | "priority" | "sets" | "minSets" | "restSec" | "source"
>;

type SessionRow = Session["exercises"][number];

/** `sets` includes the `logged` ones. */
type Choice = NextTarget & { p: Role; sets: number; logged: number };

const warmupReserve = (seconds: number) => Math.max(seconds * 0.1, 3 * 60);
const cooldownReserve = (seconds: number) => Math.max(seconds * 0.05, 2 * 60);
const healthHold = (mainTime: number) => (mainTime >= HEALTH_HOLD_MAIN_SECONDS ? mainTime * HEALTH_SHARE : 0);

/** The rules of PRD §7 that `pick`, `swapCandidates` and `adjust` share. */
function rulesOf(input: PickInput) {
  const { cycle, library, profile, history, cyclePosition, now, seed, shown = [] } = input;
  const phase = phaseAt(cycle, cyclePosition);
  const byId = new Map(library.map((e) => [e.id, e]));
  const exerciseOf = (p: Pick<Role, "exerciseId">) => byId.get(p.exerciseId)!;
  const pattern = (p: Pick<Role, "exerciseId">) => exerciseOf(p).pattern;
  const recovering = recoveringPatterns(history, byId, now);
  const allowed = cycle.prescriptions.filter(
    (p) =>
      p.phases.includes(phase.name) && !exerciseOf(p).ban && !(isGuarded(p.slot) && recovering.has(pattern(p))),
  );

  const prescribed = new Set(cycle.prescriptions.map((p) => p.exerciseId));
  const canSuggest = (id: string | null) => library.some((e) => e.id === id && !e.ban && !prescribed.has(e.id));
  const targets = new Map(
    allowed.map((prescription) => {
      const exercise = exerciseOf(prescription);
      const next = nextTarget({ exercise, prescription, equipment: profile.equipment, history, now });
      return [exercise.id, { ...next, suggestHarder: next.suggestHarder && canSuggest(exercise.harderVariant) }];
    }),
  );
  const fresh = (p: Prescription): Choice => ({ p, sets: p.sets, logged: 0, ...targets.get(p.exerciseId)! });

  const cost = ({ p, target }: Choice, sets: number) => estimateSeconds(exerciseOf(p), p, sets, target);
  const time = (choices: Choice[]) => choices.reduce((sum, c) => sum + cost(c, c.sets), 0);
  const openTime = (choices: Choice[]) =>
    choices.reduce((sum, c) => sum + openSeconds(exerciseOf(c.p), c.p, c.sets, c.logged, c.target), 0);
  const setsThatFit = (c: Choice, room: number) => [c.sets, c.p.minSets].find((sets) => cost(c, sets) <= room);

  const lastDone = lastDoneTimes(history);
  const halved = (p: Role) => 0.5 ** shown.filter((ids) => ids.includes(p.exerciseId)).length;
  const score = (p: Role) => {
    const last = lastDone.get(p.exerciseId);
    const staleness = last === undefined ? NEVER_DONE_STALENESS : Math.max(1, (now - last) / DAY_MS);
    const favorite = exerciseOf(p).favorite ? FAVORITE_FACTOR : 1;
    return p.priority * favorite * staleness * halved(p) * (phase.slotWeights[p.slot] ?? 1);
  };
  const byHash = (a: Role, b: Role) => hash(seed, a.exerciseId) - hash(seed, b.exerciseId);
  const byScore = (a: Role, b: Role) => score(b) - score(a) || byHash(a, b);
  const sinceDone = (p: Role) => (now - (lastDone.get(p.exerciseId) ?? 0)) * halved(p);
  const byLongestSinceDone = (a: Role, b: Role) => sinceDone(b) - sinceDone(a) || byHash(a, b);
  const byDisplayOrder = (a: Role, b: Role) =>
    SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot) || Number(b.anchor) - Number(a.anchor) || byScore(a, b);

  /** Pass 1: the anchors of `queue` that join `main`. */
  const addAnchors = (main: Choice[], queue: Choice[], mainTime: number): Choice[] => {
    const added: Choice[] = [];
    for (const c of queue) {
      const all = [...main, ...added];
      if (time(all.filter(({ p }) => p.anchor)) >= mainTime * ANCHOR_SHARE) break;
      const sets = setsThatFit(mainTime < SHORT_MAIN_SECONDS ? { ...c, sets: c.p.minSets } : c, mainTime - time(all));
      if (sets) added.push({ ...c, sets });
    }
    return added;
  };

  /** Pass 2: the rotating exercises of `pool` that join `main`. */
  const addRotating = (main: Choice[], pool: Prescription[], room: number, healthTarget: number): Choice[] => {
    const added: Choice[] = [];
    const queue = pool.toSorted(byScore).map(fresh);
    const goesFirst = (p: Role) => p.source === "requested" && !lastDone.has(p.exerciseId);
    for (;;) {
      const all = [...main, ...added];
      const owed = Math.max(0, healthTarget - time(all.filter(({ p }) => p.focus === "health")));
      const setsFor = (c: Choice) => setsThatFit(c, c.p.focus === "health" || goesFirst(c.p) ? room : room - owed);
      const used = all.map(({ p }) => pattern(p));
      const uses = ({ p }: Choice) => (goesFirst(p) ? -1 : used.filter((u) => u === pattern(p)).length);
      const [next] = queue
        .filter((c) => !all.some(({ p }) => p.exerciseId === c.p.exerciseId) && setsFor(c))
        .sort((a, b) => uses(a) - uses(b));
      if (!next) return added;
      const sets = setsFor(next)!;
      added.push({ ...next, sets });
      room -= cost(next, sets);
    }
  };

  /** Raises `sets` in place on the `choices` without a logged set. */
  const addSets = (choices: Choice[], mainTime: number, leftover: () => number) => {
    const anchors = choices.filter(({ p }) => p.anchor);
    const anchorsWithinCap = () =>
      time(anchors) - Math.max(0, ...anchors.map((a) => time([a]))) <= mainTime * ANCHOR_SHARE;
    for (const choice of choices.filter(({ logged }) => !logged)) {
      while (choice.sets < choice.p.sets) {
        choice.sets++;
        if (leftover() < 0 || (choice.p.anchor && !anchorsWithinCap())) {
          choice.sets--;
          break;
        }
      }
    }
  };

  const picked = (c: Choice): PickedExercise => ({
    exerciseId: c.p.exerciseId,
    slot: c.p.slot,
    anchor: c.p.anchor,
    sets: c.sets,
    target: c.target,
    weightKg: c.weightKg,
    suggestHarder: c.suggestHarder,
    estimatedSeconds: openTime([c]),
  });

  return {
    phase, allowed, exerciseOf, pattern, fresh, time, openTime, setsThatFit, byScore, byLongestSinceDone,
    byDisplayOrder, addAnchors, addRotating, addSets, picked,
  };
}

/** PRD §7. */
export function pick(input: PickInput): PickedSession {
  const {
    phase, allowed, pattern, fresh, time, setsThatFit, byScore, byLongestSinceDone, byDisplayOrder,
    addAnchors, addRotating, addSets, picked,
  } = rulesOf(input);
  const budget = input.minutes * 60;
  const warmupTime = warmupReserve(budget);
  const cooldownTime = cooldownReserve(budget);
  const mainTime = budget - warmupTime - cooldownTime;
  const allowedMain = allowed.filter(isMain);
  const anchorQueue = allowedMain.filter((p) => p.anchor).sort(byLongestSinceDone);
  const pool = allowedMain.filter((p) => !p.anchor);

  const build = (first?: Prescription): PickedSession => {
    const queue = first?.anchor ? [first, ...anchorQueue.filter((p) => p !== first)] : anchorQueue;
    const main = addAnchors([], queue.map(fresh), mainTime);
    if (first && !first.anchor) {
      const sets = setsThatFit(fresh(first), mainTime - time(main));
      if (sets) main.push({ ...fresh(first), sets });
    }
    main.push(...addRotating(main, pool, mainTime - time(main), healthHold(mainTime)));

    const mainPatterns = new Set(main.map(({ p }) => pattern(p)));
    const fillReserve = (slot: Prescription["slot"], room: number) => {
      const choices: Choice[] = [];
      const queue = allowed
        .filter((p) => p.slot === slot)
        .sort((a, b) => Number(mainPatterns.has(pattern(b))) - Number(mainPatterns.has(pattern(a))) || byScore(a, b));
      for (const c of queue.map(fresh)) {
        const sets = setsThatFit(c, room - time(choices));
        if (sets) choices.push({ ...c, sets });
      }
      return choices;
    };
    const reserves = [...fillReserve("warmup", warmupTime), ...fillReserve("cooldown", cooldownTime)];

    const leftover = () => budget - time([...reserves, ...main]);
    main.push(...addRotating(main, pool, leftover(), 0));
    addSets(main, mainTime, leftover);
    // Only here: longer cooldowns cost anchors when `adjust` cuts the session.
    if (budget - leftover() < budget * FILL_SHARE) addSets(reserves, mainTime, leftover);

    return {
      pickerVersion: PICKER_VERSION,
      phase: phase.name,
      exercises: [...reserves, ...main].sort((a, b) => byDisplayOrder(a.p, b.p)).map(picked),
      estimatedSeconds: budget - leftover(),
    };
  };

  const session = build();
  const last = input.shown?.at(-1);
  if (!last || session.exercises.some((e) => isMain(e) && !last.includes(e.exerciseId))) return session;
  for (const p of allowedMain.filter(({ exerciseId }) => !last.includes(exerciseId)).sort(byScore)) {
    const other = build(p);
    if (other.exercises.some(({ exerciseId }) => exerciseId === p.exerciseId)) return other;
  }
  return session;
}

/**
 * PRD T8: up to 3, best first. A candidate may run past `input.minutes`, at `minSets`.
 * Mid-session: `input` and `leaveOut` as for `adjust`, `estimatedSeconds` of the open sets.
 */
export function swapCandidates(
  input: PickInput,
  exercises: Pick<PickedExercise, "exerciseId" | "slot" | "estimatedSeconds">[],
  exerciseId: string,
  leaveOut: readonly string[],
): PickedExercise[] {
  const { allowed, pattern, fresh, setsThatFit, byScore, picked } = rulesOf(input);
  const old = exercises.find((e) => e.exerciseId === exerciseId)!;
  const out = new Set([...leaveOut, ...exercises.map((e) => e.exerciseId)]);
  const free = allowed.filter((p) => !out.has(p.exerciseId)).sort(byScore);
  const samePattern = (p: Prescription) => pattern(p) === pattern(old);
  const sameSlot = (p: Prescription) => p.slot === old.slot;
  const room = exercises.reduce((left, e) => (e === old ? left : left - e.estimatedSeconds), input.minutes * 60);
  return [
    ...free.filter((p) => samePattern(p) && (isMain(old) ? isMain(p) : sameSlot(p))),
    ...free.filter((p) => !samePattern(p) && sameSlot(p)),
  ]
    .slice(0, 3)
    .map(fresh)
    .map((c) => picked({ ...c, sets: setsThatFit(c, room) ?? c.p.minSets }));
}

/**
 * PRD L10: the whole session, in display order, for `input.minutes` left. `sets` counts the set rows,
 * `estimatedSeconds` covers the open ones. The caller merges by id.
 * `input`: `cyclePosition`, `now` and `seed` as at session start.
 * `exercises`: a skipped one is absent, or carries only its logged sets.
 * `leaveOut`: every id removed, swapped out, skipped, or trimmed by an earlier adjust.
 */
export function adjust(
  input: PickInput,
  exercises: SessionRow[],
  leaveOut: readonly string[],
): Pick<PickedSession, "exercises" | "estimatedSeconds"> {
  const {
    allowed, exerciseOf, fresh, time, openTime, byScore, byLongestSinceDone, byDisplayOrder,
    addAnchors, addRotating, addSets, picked,
  } = rulesOf(input);
  const remaining = input.minutes * 60;
  const prescribed = new Map(input.cycle.prescriptions.map((p) => [p.exerciseId, p]));
  const rows = exercises
    .map((row) => choiceOf(row, prescribed.get(row.exerciseId)))
    .filter(({ p, logged }) => logged || p.slot === "cooldown" || !exerciseOf(p).ban);

  let session = rows;
  const main = () => session.filter(({ p }) => isMain(p));
  const left = () => remaining - openTime(session);
  const mainTime = () => left() + time(main());

  /** Takes sets from the lowest scorer; at `minSets` it goes. */
  const trim = (choices: Choice[], room: number): Choice[] => {
    const kept = choices.toSorted((a, b) => byScore(a.p, b.p));
    while (kept.length && time(kept) > room) {
      const lowest = kept.pop()!;
      if (lowest.sets > lowest.p.minSets) kept.push({ ...lowest, sets: lowest.sets - 1 });
    }
    return kept;
  };

  if (left() < 0) {
    const stays = ({ p, logged }: Choice) => logged > 0 || p.slot === "cooldown";
    const open = rows.filter((c) => !stays(c));
    const started = main().some(({ logged }) => logged);
    session = rows.filter(stays);
    if (!started) {
      const warmups = open.filter(({ p }) => !isMain(p));
      session = [...session, ...trim(warmups, Math.min(left(), warmupReserve(remaining)))];
    }
    // Priority 0: the prescription left the cycle.
    const anchors = open.filter(({ p }) => p.anchor && p.priority).sort((a, b) => byLongestSinceDone(a.p, b.p));
    const held = addAnchors(main(), anchors, mainTime());
    session = [...session, ...held];
    const rest = open.filter(({ p }) => (started || isMain(p)) && !held.some((c) => c.p === p));
    session = [...session, ...trim(rest, left())];
  } else {
    const out = new Set([...leaveOut, ...exercises.map((e) => e.exerciseId)]);
    const free = allowed.filter((p) => isMain(p) && !out.has(p.exerciseId));
    const anchors = free.filter((p) => p.anchor).sort(byLongestSinceDone);
    session = [...session, ...addAnchors(main(), anchors.map(fresh), mainTime())];
    const pool = free.filter((p) => !p.anchor);
    for (const hold of [healthHold(mainTime()), 0]) {
      session = [...session, ...addRotating(main(), pool, left(), hold)];
    }
  }
  addSets(main(), mainTime(), left);

  const position = ({ p }: Choice) => exercises.findIndex((e) => e.exerciseId === p.exerciseId);
  const ordered = insertJoined(
    session.filter((c) => position(c) >= 0).sort((a, b) => position(a) - position(b)),
    session.filter((c) => position(c) < 0).sort((a, b) => byDisplayOrder(a.p, b.p)),
  );
  return { exercises: ordered.map(picked), estimatedSeconds: openTime(ordered) };
}

/** Without a prescription (it left the cycle) the row scores 0. */
function choiceOf(row: SessionRow, prescription?: Prescription): Choice {
  const { exerciseId, slot, anchor, restSec, target, log } = row;
  const sets = log.length;
  const p = prescription ?? { focus: "goal", priority: 0, source: "generated", sets, minSets: sets };
  return {
    p: { ...p, exerciseId, slot, anchor, restSec, minSets: Math.min(p.minSets, sets) },
    sets,
    logged: log.filter((set) => set !== null).length,
    target,
    weightKg: row.weightKg ?? null,
    suggestHarder: row.suggestHarder ?? false,
  };
}

/** By slot, below the last logged row and above the cooldown: the app moves on downward. */
function insertJoined(rows: Choice[], joined: Choice[]): Choice[] {
  const all = [...rows];
  const start = rows.findLastIndex(({ p, logged }) => logged && p.slot !== "cooldown") + 1;
  for (const c of joined) {
    const below = all.findIndex(({ p }, i) => i >= start && SLOTS.indexOf(p.slot) > SLOTS.indexOf(c.p.slot));
    all.splice(below < 0 ? all.length : below, 0, c);
  }
  return all;
}

export function phaseAt({ phases, totalMinutes }: Pick<Cycle, "phases" | "totalMinutes">, position: number): Phase {
  // Fractional minutes plus jump credit can sum to just under the boundary.
  const index = Math.floor((position * phases.length) / totalMinutes + 1e-9);
  return phases[Math.min(index, phases.length - 1)]!;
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
