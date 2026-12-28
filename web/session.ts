import { cyclePosition as sumPosition, openSeconds, trainedMinutes as estimateTrained } from "../core/estimate.ts";
import { MAX_ANCHORS, MIN_ANCHORS } from "../core/lint.ts";
import {
  type HistorySession, type PickedExercise, type PickedSession, type PickInput, swapCandidates,
} from "../core/picker.ts";
import {
  type Cycle, type Exercise, isMain, isTimed, isWeighted, LoggedSet, type Phase, PHASES, type Prescription, rangeOf, type Session,
  SessionMinutes, SLOTS,
} from "../core/schema.ts";
import type { Change, StoredDoc } from "./store.ts";

export type CycleDoc = Extract<StoredDoc, { kind: "cycle" }>;
export type SessionDoc = Extract<StoredDoc, { kind: "session" }>;
export type SessionChange = Extract<Change, { kind: "session" }>;
export type SessionExercise = Session["exercises"][number];
type Log = SessionExercise["log"];

const live = (docs: StoredDoc[]) => docs.filter((doc) => !doc.deleted);

export const libraryOf = (docs: StoredDoc[]) => docs.filter((doc) => doc.kind === "exercise").map(({ body }) => body);

/** Two devices that each loaded a cycle before syncing leave two: the newest counts. */
export function liveCycle(docs: StoredDoc[]): CycleDoc | undefined {
  return live(docs)
    .filter((doc) => doc.kind === "cycle")
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

export const prescriptionId = (cycleId: string, exerciseId: string) =>
  `${cycleId.replace("cycle:", "prescription:")}:${exerciseId}`;

const prescriptionDocs = (docs: StoredDoc[], cycleId: string) =>
  live(docs)
    .filter((doc) => doc.kind === "prescription")
    .filter(({ id }) => id.startsWith(prescriptionId(cycleId, "")));

export const prescriptionsOf = (docs: StoredDoc[], cycleId: string): Prescription[] =>
  prescriptionDocs(docs, cycleId).map(({ body }) => body);

export const prescriptionDoc = (docs: StoredDoc[], cycleId: string, exerciseId: string) =>
  prescriptionDocs(docs, cycleId).find(({ body }) => body.exerciseId === exerciseId);

export const whyOf = (docs: StoredDoc[], cycleId: string, exerciseId: string) =>
  prescriptionDoc(docs, cycleId, exerciseId)?.body.why;

const sessions = (docs: StoredDoc[]): SessionDoc[] =>
  live(docs)
    .filter((doc) => doc.kind === "session")
    .sort((a, b) => b.body.startedAt - a.body.startedAt);

export const isUnfinished = (doc: StoredDoc) =>
  !doc.deleted && doc.kind === "session" && doc.body.finishedAt === null;

export function unfinishedSession(docs: StoredDoc[]): SessionDoc | undefined {
  return sessions(docs).find(isUnfinished);
}

/** Newest first, across cycles. */
export const finishedSessions = (docs: StoredDoc[]) => sessions(docs).filter(({ body }) => body.finishedAt !== null);

export const loggedSets = ({ log }: Pick<SessionExercise, "log">) => log.filter((set) => set !== null);

const loggedValues = (exercise: SessionExercise) => loggedSets(exercise).map(({ value }) => value);

export const hasLoggedSets = ({ exercises }: Session) => exercises.some((e) => loggedSets(e).length);

export const IDLE_MS = 12 * 3600 * 1000;

/** The time limit: `closesAt` never ends a session without logged sets. */
export const isResumable = ({ body, updatedAt }: SessionDoc, timerRuns: boolean, now: number) =>
  hasLoggedSets(body) ||
  timerRuns ||
  ((!!body.swaps || body.exercises.some((e) => e.skipped)) && now - updatedAt < IDLE_MS);

/** In minutes. */
export function positionIn(docs: StoredDoc[], cycleId: string): number {
  const minutes = finishedSessions(docs)
    .filter(({ body }) => body.pick.state.cycleId === cycleId)
    .map(({ body }) => body.trainedMinutes!);
  return sumPosition(minutes, 0);
}

/** What the user sets on a library exercise. */
export type Mark = Partial<Pick<Exercise, "favorite" | "ban">>;

/** Finished sessions in a row, from the newest, that swapped the exercise out. Those that did not propose it do not count. */
export function swapStreak(docs: StoredDoc[], exerciseId: string): number {
  let streak = 0;
  for (const { body } of finishedSessions(docs)) {
    if (body.swaps?.some(({ to }) => to === exerciseId)) continue;
    if (body.swaps?.some(({ from }) => from === exerciseId)) streak++;
    else if (body.removed.includes(exerciseId) || body.exercises.some((e) => e.exerciseId === exerciseId)) break;
  }
  return streak;
}

const DAY = 24 * 60 * 60_000;
const MAX_DATE = 8.64e15;

/** `now` can lag behind a synced session's `startedAt`. */
export function homeStats(docs: StoredDoc[], cycle: CycleDoc, now: number) {
  const finished = finishedSessions(docs).map(({ body }) => body);
  const minutesIn = (days: number) =>
    finished.filter(({ startedAt }) => startedAt > now - days * DAY).reduce((sum, s) => sum + s.trainedMinutes!, 0);
  const left = cycle.body.totalMinutes - positionIn(docs, cycle.id);
  // The same tolerance as `phaseAt`: fractional minutes can sum to just under a whole.
  const complete = left <= 1e-9;
  // A break of over 28 days restarts the pace: the empty weeks before the return would lower it.
  const first = finished.find(({ startedAt }, i) => {
    const previous = finished[i + 1];
    return !previous || startedAt - previous.startedAt > 28 * DAY;
  });
  const paceDays = first && Math.min(Math.max((now - first.startedAt) / DAY, 7), 28);
  const minutes = minutesIn(28);
  // Capped: a backup can hold a tiny fraction of a minute, and formatting a date out of range throws.
  const endsAt =
    !complete && paceDays && minutes > 0 ? Math.min(now + ((left * paceDays) / minutes) * DAY, MAX_DATE) : undefined;
  return {
    weekMinutes: Math.floor(minutesIn(7) + 1e-9),
    complete,
    endsAt,
    daysSinceLast: finished[0] && calendarDays(finished[0].startedAt, now),
  };
}

/** On the device's calendar, at least 0. */
function calendarDays(from: number, to: number): number {
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  // Rounded: days have 23 or 25 hours when the clocks change.
  return Math.max(0, Math.round((midnight(to) - midnight(from)) / DAY));
}

/** "2026-12-26", on the device's calendar. */
export function localDate(time: number): string {
  const date = new Date(time);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

export function lastMinutes(docs: StoredDoc[]): number {
  return sessions(docs)[0]?.body.pick.state.minutes ?? 30;
}

// Number() alone takes "1e2" and "0x1E".
const wholeNumber = (text: string) => (/^\s*\d+\s*$/.test(text) ? Number(text) : undefined);

export const parseMinutes = (text: string) => SessionMinutes.safeParse(wholeNumber(text)).data;

/** What a proposal depends on besides the docs and the minutes; `leftOut` exercises are no candidates either. */
export type Draw = Omit<Session["pick"], "state" | "pickerVersion">;

export function pickInput(
  docs: StoredDoc[],
  cycle: CycleDoc,
  { now, seed, shown, leftOut = [] }: Draw,
): Omit<PickInput, "minutes"> {
  // The picker suggests a harder variant that has no prescription; a left-out one lost its own below.
  const library = libraryOf(live(docs)).map((e) =>
    e.harderVariant && leftOut.includes(e.harderVariant) ? { ...e, harderVariant: null } : e,
  );
  const ids = new Set(library.map(({ id }) => id));
  const prescriptions = prescriptionsOf(docs, cycle.id)
    // A backup's docs are checked one by one, so it can miss an exercise.
    .filter(({ exerciseId }) => ids.has(exerciseId) && !leftOut.includes(exerciseId));
  const history = finishedSessions(docs).map(
    ({ body }): HistorySession => ({
      startedAt: body.startedAt,
      exercises: body.exercises
        .filter(({ exerciseId }) => ids.has(exerciseId))
        .map((e) => ({ exerciseId: e.exerciseId, slot: e.slot, sets: loggedSets(e), range: e.range })),
    }),
  );
  const profile = live(docs).find((doc) => doc.kind === "profile")?.body ?? { equipment: [] };
  const cyclePosition = positionIn(docs, cycle.id);
  return { cycle: { ...cycle.body, prescriptions }, library, profile, history, cyclePosition, now, seed, shown };
}

/** From the id swapped out to the exercise swapped in. */
export type Swaps = ReadonlyMap<string, PickedExercise>;

type SetupRow = PickedExercise & { proposedId: string };

/** Skips a swap to an exercise the session already holds, as other minutes can propose it. */
export function applySwaps(proposal: PickedExercise[], swaps: Swaps) {
  const held = new Set(proposal.map(({ exerciseId }) => exerciseId));
  const applied: NonNullable<Session["swaps"]> = [];
  const rows = proposal.map((proposed): SetupRow => {
    let row = proposed;
    for (;;) {
      const next = swaps.get(row.exerciseId);
      if (!next || held.has(next.exerciseId)) return { ...row, proposedId: proposed.exerciseId };
      held.add(next.exerciseId);
      applied.push({ from: row.exerciseId, to: next.exerciseId });
      row = next;
    }
  });
  return { rows, applied };
}

export const mainIds = (exercises: PickedExercise[]) => exercises.filter(isMain).map(({ exerciseId }) => exerciseId);

export function reshuffle(
  { now, shown = [], leftOut = [] }: Draw,
  seed: number,
  proposal: PickedExercise[],
  removed: ReadonlySet<string>,
  swaps: Swaps,
): Draw {
  const out = [...new Set([...leftOut, ...removed, ...swaps.keys()])];
  return { now, seed, shown: [...shown, mainIds(proposal)], ...(out.length > 0 && { leftOut: out }) };
}

export const without = <Row extends PickedExercise>(exercises: Row[], removed: ReadonlySet<string>) =>
  exercises.filter(({ exerciseId }) => !removed.has(exerciseId));

/** A picked exercise as the session doc keeps it, all sets open. */
function sessionRow({ estimatedSeconds, ...exercise }: PickedExercise, { prescriptions }: Cycle): SessionExercise {
  const prescription = prescriptions.find((p) => p.exerciseId === exercise.exerciseId)!;
  return {
    ...exercise,
    range: rangeOf(prescription),
    restSec: prescription.restSec,
    log: Array<null>(exercise.sets).fill(null),
  };
}

type Start = {
  docs: StoredDoc[];
  cycleId: string;
  draw: Draw;
  input: PickInput;
  picked: PickedSession;
  swapped: ReturnType<typeof applySwaps>;
  /** May name exercises outside this proposal, removed at other minutes. */
  removed: ReadonlySet<string>;
  startedAt: number;
};

/** Overwrites an unfinished session, unless it has logged sets. */
export function sessionChange(start: Start): SessionChange {
  const { docs, cycleId, draw, input, picked, swapped, removed, startedAt } = start;
  const { cycle, cyclePosition, minutes } = input;
  const { rows, applied } = swapped;
  const body: Session = {
    startedAt,
    finishedAt: null,
    pick: { state: { cycleId, cyclePosition, minutes }, ...draw, pickerVersion: picked.pickerVersion },
    exercises: without(rows, removed).map(({ proposedId, ...row }) => sessionRow(row, cycle)),
    removed: rows.map(({ exerciseId }) => exerciseId).filter((id) => removed.has(id)),
    ...(applied.length > 0 && { swaps: applied }),
    trainedMinutes: null,
  };
  const unfinished = unfinishedSession(docs);
  const id = unfinished && !hasLoggedSets(unfinished.body) ? unfinished.id : `session:${crypto.randomUUID()}`;
  return { id, kind: "session", body };
}

/** `target`: a text for a range. */
export function doseText(
  { sets, target, weightKg }: Pick<SessionExercise, "sets" | "weightKg"> & { target: number | string },
  { measure, perSide }: Pick<Exercise, "measure" | "perSide">,
): string {
  const unit = isTimed(measure) ? "s" : target === 1 ? "rep" : "reps";
  const load = weightKg ? ` at ${weightKg} kg` : "";
  return `${sets} ${sets === 1 ? "set" : "sets"} of ${target} ${unit}${load}${perSide ? ", each side" : ""}`;
}

export const loggedCount = (exercise: SessionExercise) => loggedSets(exercise).length;

export const loggedTotal = ({ exercises }: Session) => exercises.reduce((sum, e) => sum + loggedCount(e), 0);

export const openCount = (exercise: SessionExercise) =>
  exercise.skipped ? 0 : exercise.log.length - loggedCount(exercise);

export const openTotal = ({ exercises }: Session) => exercises.reduce((sum, e) => sum + openCount(e), 0);

function openTime(row: SessionExercise, library: Exercise[]): number {
  if (!openCount(row)) return 0;
  const exercise = library.find(({ id }) => id === row.exerciseId)!;
  return openSeconds(exercise, row, row.log.length, loggedCount(row), row.target);
}

/** Whole minutes for the open sets, at least 1. Undefined without open sets. */
export function minutesLeft({ exercises }: Session, library: Exercise[]): number | undefined {
  if (!exercises.some(openCount)) return;
  const seconds = exercises.reduce((sum, row) => sum + openTime(row, library), 0);
  return Math.max(1, Math.round(seconds / 60));
}

const withRow = (session: Session, exerciseId: string, change: (row: SessionExercise) => SessionExercise): Session => ({
  ...session,
  exercises: session.exercises.map((e) => (e.exerciseId === exerciseId ? change(e) : e)),
});

export const withLog = (session: Session, exerciseId: string, log: Log) =>
  withRow(session, exerciseId, (row) => ({ ...row, log }));

export const skip = (session: Session, exerciseId: string) =>
  withRow(session, exerciseId, (row) => ({ ...row, skipped: true }));

export const addBack = (session: Session, exerciseId: string) =>
  withRow(session, exerciseId, ({ skipped, ...row }) => row);

/** What can take the place of an exercise mid-session. `back`: the one it was swapped in for. */
export function swapOptions(
  docs: StoredDoc[],
  session: Session,
  exerciseId: string,
): { candidates: SessionExercise[]; back?: SessionExercise } {
  const { state, ...draw } = session.pick;
  const cycle = live(docs).find((doc): doc is CycleDoc => doc.kind === "cycle" && doc.id === state.cycleId);
  if (!cycle) return { candidates: [] };
  const library = libraryOf(docs);
  const input = {
    ...pickInput(docs, cycle, draw),
    cyclePosition: state.cyclePosition,
    // Not by the clock: idle time would cut sets.
    minutes: state.minutes - loggedMinutes(session, library),
  };
  const rows = session.exercises.map((row) => ({ ...row, estimatedSeconds: openTime(row, library) }));
  const candidates = (leaveOut: string[]) =>
    swapCandidates(input, rows, exerciseId, leaveOut).map((row) => sessionRow(row, input.cycle));
  const { removed, swaps = [] } = session;
  const from = swaps.findLast(({ to }) => to === exerciseId)?.from;
  return {
    candidates: candidates([...removed, ...swaps.map(({ from }) => from)]),
    back: from === undefined ? undefined : candidates(library.map(({ id }) => id).filter((id) => id !== from))[0],
  };
}

/** `row`: from `swapOptions`. Swapping back drops the record of the swap. */
export function swapIn(session: Session, exerciseId: string, row: SessionExercise): Session {
  const { swaps = [], ...rest } = withRow(session, exerciseId, () => row);
  const undone = swaps.findLastIndex(({ from, to }) => from === row.exerciseId && to === exerciseId);
  const next = undone < 0 ? [...swaps, { from: exerciseId, to: row.exerciseId }] : swaps.toSpliced(undone, 1);
  return { ...rest, ...(next.length > 0 && { swaps: next }) };
}

/** The next exercise below with open sets, else the first above. */
export function nextOpen(exercises: SessionExercise[], exerciseId: string): string | undefined {
  const at = exercises.findIndex((e) => e.exerciseId === exerciseId);
  return [...exercises.slice(at + 1), ...exercises.slice(0, at)].find(openCount)?.exerciseId;
}

/** From the latest finished session that logged the exercise, in any cycle. */
export function previousLog(docs: StoredDoc[], exerciseId: string): Log {
  return (
    finishedSessions(docs)
      .flatMap(({ body }) => body.exercises)
      .find((e) => e.exerciseId === exerciseId && loggedCount(e))?.log ?? []
  );
}

/** Input texts of a set row. */
export type SetTexts = { weight: string; value: string };

export const textsOf = ({ weightKg, value }: LoggedSet): SetTexts => ({
  weight: String(weightKg ?? ""),
  value: String(value),
});

export function prefill(row: Pick<SessionExercise, "log" | "target" | "weightKg">): SetTexts {
  const { weightKg = null } = row.log.findLast((set) => set !== null) ?? row;
  return textsOf({ weightKg, value: row.target });
}

/** An invalid field comes back undefined. */
export function parseSet(
  { weight, value }: SetTexts,
  measure: Exercise["measure"],
): { [K in keyof LoggedSet]: LoggedSet[K] | undefined } {
  const { shape } = LoggedSet;
  const kg = /^\s*(\d+([.,]\d*)?|[.,]\d+)\s*$/.test(weight) ? Number(weight.replace(",", ".")) : undefined;
  return {
    weightKg: isWeighted(measure) ? shape.weightKg.safeParse(kg).data : null,
    value: shape.value.safeParse(wholeNumber(value)).data,
  };
}

/** Without a measure, for an exercise missing from the library: no unit. */
export function setText({ weightKg, value }: LoggedSet, measure: Exercise["measure"] | undefined): string {
  if (measure && isTimed(measure)) return weightKg === null ? `${value} s` : `${weightKg} kg × ${value} s`;
  return weightKg === null ? String(value) : `${weightKg} × ${value}`;
}

type Unit = Pick<Exercise, "measure" | "perSide">;

export function setsText(sets: LoggedSet[], exercise: Unit | undefined): { values: string; unit: string } {
  const values = sets.map((set) => setText(set, exercise?.measure)).join(", ");
  if (!exercise) return { values, unit: "" };
  const reps = sets.every(({ value }) => value === 1) ? "rep" : "reps";
  const unit =
    // setText puts the units on each timed set.
    isTimed(exercise.measure) ? "" : sets.some(({ weightKg }) => weightKg !== null) ? "kg × reps" : reps;
  return { values, unit: [unit, exercise.perSide && "each side"].filter(Boolean).join(", ") };
}

/** Newest first. */
export function recordOf(docs: StoredDoc[], exerciseId: string) {
  const exposures = finishedSessions(docs)
    .map(({ id, body: { startedAt, exercises } }) => ({
      id,
      startedAt,
      sets: exercises.filter((e) => e.exerciseId === exerciseId).flatMap(loggedSets),
    }))
    .filter(({ sets }) => sets.length);
  const load = ({ weightKg }: LoggedSet) => weightKg ?? 0;
  // Oldest first: in a tie, the first session that reached it wins.
  const [best] = exposures
    .toReversed()
    .flatMap(({ startedAt, sets }) => sets.map((set) => ({ startedAt, set })))
    .sort((a, b) => load(b.set) - load(a.set) || b.set.value - a.set.value);
  return { exposures, best };
}

const loggedMinutes = ({ exercises }: Session, library: Exercise[]) =>
  estimateTrained(exercises.map((e) => ({ ...e, sets: loggedValues(e) })), library);

export const finish = (session: Session, library: Exercise[], finishedAt: number): Session => ({
  ...session,
  finishedAt,
  trainedMinutes: loggedMinutes(session, library),
});

export const PHASE_LABELS = { base: "Base", build: "Build", peak: "Peak" };

/** "Base, Build" */
export const phaseText = (names: Phase["name"][]) =>
  PHASES.filter((name) => names.includes(name)).map((name) => PHASE_LABELS[name]).join(", ");

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** `prescription`: undefined outside the cycle. */
export type ReviewRow = { exercise: Exercise; prescription: Prescription | undefined };

/** `anchors`, `favorites`, `banned`: true shows only those. */
export type ReviewFilters = {
  show: Phase["name"] | "cycle" | "library";
  focus: Prescription["focus"] | "all";
  anchors: boolean;
  favorites: boolean;
  banned: boolean;
};

/** The live library by name: a mark must not move a row. */
export function reviewRows(docs: StoredDoc[], cycleId: string): ReviewRow[] {
  const prescriptions = new Map(prescriptionsOf(docs, cycleId).map((p) => [p.exerciseId, p]));
  return libraryOf(live(docs))
    .map((exercise) => ({ exercise, prescription: prescriptions.get(exercise.id) }))
    .sort((a, b) => a.exercise.name.localeCompare(b.exercise.name));
}

export const isAnchor = (prescription: Prescription) => isMain(prescription) && prescription.anchor;

/** In slot order, without empty groups. */
export function reviewGroups(rows: ReviewRow[], { show, focus, anchors, favorites, banned }: ReviewFilters) {
  const kept = rows.filter(
    ({ exercise, prescription: p }) =>
      (show === "library" || (p && (show === "cycle" || p.phases.includes(show)))) &&
      (focus === "all" || p?.focus === focus) &&
      (!anchors || (p && isAnchor(p))) &&
      (!favorites || exercise.favorite) &&
      (!banned || exercise.ban),
  );
  return [...SLOTS, undefined]
    .map((slot) => ({
      title: slot ? capital(slot) : "Not in this cycle",
      rows: kept.filter(({ prescription }) => prescription?.slot === slot),
    }))
    .filter(({ rows }) => rows.length);
}

/** Why the exercise's anchor mark cannot flip. Checks only the limit the change moves toward, so a repair passes. */
export function anchorRefusal(rows: ReviewRow[], changed: Prescription): string | undefined {
  const others = rows.flatMap(({ prescription: p }) =>
    p && p.exerciseId !== changed.exerciseId && isAnchor(p) ? [p] : [],
  );
  const fault = (rule: string, what: string, breaks: (anchors: Prescription[]) => boolean) => {
    const phases = changed.phases.filter((name) => breaks(others.filter((p) => p.phases.includes(name))));
    return phases.length > 0 && `${rule} ${what} in: ${phaseText(phases)}.`;
  };
  const noHealth = (anchors: Prescription[]) => !anchors.some((p) => p.focus === "health");
  const faults = changed.anchor
    ? [
        fault(`At least ${MIN_ANCHORS} anchors per phase.`, "Too few", (anchors) => anchors.length < MIN_ANCHORS),
        changed.focus === "health" && fault("Each phase needs a health anchor.", "None left", noHealth),
      ]
    : [fault(`At most ${MAX_ANCHORS} anchors per phase.`, "Too many", (anchors) => anchors.length >= MAX_ANCHORS)];
  const text = faults.filter(Boolean).join(" ");
  return text ? `Not changed. ${text}` : undefined;
}

/** "3 sets of 6–10 reps, each side, 90 s rest" */
export function rangeText(prescription: Prescription, exercise: Exercise): string {
  const { sets, restSec } = prescription;
  const [low, high] = rangeOf(prescription);
  const dose = doseText({ sets, target: low === high ? low : `${low}–${high}` }, exercise);
  return restSec ? `${dose}, ${restSec} s rest` : dose;
}
