import { cyclePosition as sumPosition, estimateSeconds, trainedMinutes as estimateTrained } from "../core/estimate.ts";
import type { HistorySession, PickedExercise, PickedSession, PickInput } from "../core/picker.ts";
import { type Exercise, LoggedSet, type Session, SessionMinutes } from "../core/schema.ts";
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

const sessions = (docs: StoredDoc[]): SessionDoc[] =>
  live(docs)
    .filter((doc) => doc.kind === "session")
    .sort((a, b) => b.body.startedAt - a.body.startedAt);

export const isUnfinished = (doc: StoredDoc) =>
  !doc.deleted && doc.kind === "session" && doc.body.finishedAt === null;

export function unfinishedSession(docs: StoredDoc[]): SessionDoc | undefined {
  return sessions(docs).find(isUnfinished);
}

const finishedSessions = (docs: StoredDoc[]) => sessions(docs).filter(({ body }) => body.finishedAt !== null);

const loggedSets = ({ log }: Pick<SessionExercise, "log">) => log.filter((set) => set !== null);

const loggedValues = (exercise: SessionExercise) => loggedSets(exercise).map(({ value }) => value);

export const hasLoggedSets = ({ exercises }: Session) => exercises.some((e) => loggedSets(e).length);

/** In minutes. */
export function positionIn(docs: StoredDoc[], cycleId: string): number {
  const minutes = finishedSessions(docs)
    .filter(({ body }) => body.pick.state.cycleId === cycleId)
    .map(({ body }) => body.trainedMinutes!);
  return sumPosition(minutes, 0);
}

export function lastMinutes(docs: StoredDoc[]): number {
  return sessions(docs)[0]?.body.pick.state.minutes ?? 30;
}

// Number() alone takes "1e2" and "0x1E".
const wholeNumber = (text: string) => (/^\s*\d+\s*$/.test(text) ? Number(text) : undefined);

export const parseMinutes = (text: string) => SessionMinutes.safeParse(wholeNumber(text)).data;

export function pickInput(
  docs: StoredDoc[],
  cycle: CycleDoc,
  now: number,
  seed: number,
): Omit<PickInput, "minutes"> {
  const library = libraryOf(live(docs));
  const ids = new Set(library.map(({ id }) => id));
  const prefix = cycle.id.replace("cycle:", "prescription:");
  const prescriptions = live(docs)
    .filter((doc) => doc.kind === "prescription")
    .filter(({ id }) => id.startsWith(`${prefix}:`))
    .map(({ body }) => body)
    // A backup's docs are checked one by one, so it can miss an exercise.
    .filter(({ exerciseId }) => ids.has(exerciseId));
  const history = finishedSessions(docs).map(
    ({ body }): HistorySession => ({
      startedAt: body.startedAt,
      exercises: body.exercises
        .filter(({ exerciseId }) => ids.has(exerciseId))
        .map((e) => ({ exerciseId: e.exerciseId, slot: e.slot, sets: loggedValues(e) })),
    }),
  );
  const cyclePosition = positionIn(docs, cycle.id);
  return { cycle: { ...cycle.body, prescriptions }, library, history, cyclePosition, now, seed };
}

export const without = (exercises: PickedExercise[], removed: ReadonlySet<string>) =>
  exercises.filter(({ exerciseId }) => !removed.has(exerciseId));

type Start = {
  docs: StoredDoc[];
  cycleId: string;
  input: PickInput;
  picked: PickedSession;
  /** May name exercises outside this proposal, removed at other minutes. */
  removed: ReadonlySet<string>;
  startedAt: number;
};

/** Overwrites an unfinished session, unless it has logged sets. */
export function sessionChange({ docs, cycleId, input, picked, removed, startedAt }: Start): SessionChange {
  const { cycle, cyclePosition, minutes, now, seed } = input;
  const restSec = new Map(cycle.prescriptions.map((p) => [p.exerciseId, p.restSec]));
  const body: Session = {
    startedAt,
    finishedAt: null,
    pick: { state: { cycleId, cyclePosition, minutes }, now, seed, pickerVersion: picked.pickerVersion },
    exercises: without(picked.exercises, removed).map(({ estimatedSeconds, ...exercise }) => ({
      ...exercise,
      restSec: restSec.get(exercise.exerciseId)!,
      log: Array<null>(exercise.sets).fill(null),
    })),
    removed: picked.exercises.map(({ exerciseId }) => exerciseId).filter((id) => removed.has(id)),
    trainedMinutes: null,
  };
  const unfinished = unfinishedSession(docs);
  const id = unfinished && !hasLoggedSets(unfinished.body) ? unfinished.id : `session:${crypto.randomUUID()}`;
  return { id, kind: "session", body };
}

export function doseText(
  { sets, target }: Pick<PickedExercise, "sets" | "target">,
  { measure, perSide }: Pick<Exercise, "measure" | "perSide">,
): string {
  const unit = measure === "duration" ? "s" : target === 1 ? "rep" : "reps";
  return `${sets} ${sets === 1 ? "set" : "sets"} of ${target} ${unit}${perSide ? ", each side" : ""}`;
}

export const loggedCount = (exercise: SessionExercise) => loggedSets(exercise).length;

export const loggedTotal = ({ exercises }: Session) => exercises.reduce((sum, e) => sum + loggedCount(e), 0);

export const openCount = (exercise: SessionExercise) => exercise.log.length - loggedCount(exercise);

/** Whole minutes for the open sets, at least 1. Undefined without open sets. */
export function minutesLeft({ exercises }: Session, library: Exercise[]): number | undefined {
  if (!exercises.some(openCount)) return;
  const seconds = exercises.reduce((sum, row) => {
    const exercise = library.find(({ id }) => id === row.exerciseId)!;
    const estimate = (sets: number) => (sets ? estimateSeconds(exercise, row, sets, row.target) : 0);
    return sum + estimate(row.log.length) - estimate(loggedCount(row));
  }, 0);
  return Math.max(1, Math.round(seconds / 60));
}

export function withLog(session: Session, exerciseId: string, log: Log): Session {
  return { ...session, exercises: session.exercises.map((e) => (e.exerciseId === exerciseId ? { ...e, log } : e)) };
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

export function prefill({ log, target }: Pick<SessionExercise, "log" | "target">, previous: Log, index: number): SetTexts {
  const { weightKg = null } = log.findLast((set) => set !== null) ?? previous[index] ?? {};
  return textsOf({ weightKg, value: target });
}

/** An invalid field comes back undefined. */
export function parseSet(
  { weight, value }: SetTexts,
  measure: Exercise["measure"],
): { [K in keyof LoggedSet]: LoggedSet[K] | undefined } {
  const { shape } = LoggedSet;
  const kg = /^\s*(\d+([.,]\d*)?|[.,]\d+)\s*$/.test(weight) ? Number(weight.replace(",", ".")) : undefined;
  return {
    weightKg: measure === "weight_reps" ? shape.weightKg.safeParse(kg).data : null,
    value: shape.value.safeParse(wholeNumber(value)).data,
  };
}

export function setText({ weightKg, value }: LoggedSet, measure: Exercise["measure"]): string {
  if (measure === "duration") return `${value} s`;
  return weightKg === null ? String(value) : `${weightKg} × ${value}`;
}

export function finish(session: Session, library: Exercise[], finishedAt: number): Session {
  const logged = session.exercises.map((e) => ({ ...e, sets: loggedValues(e) }));
  return { ...session, finishedAt, trainedMinutes: estimateTrained(logged, library) };
}
