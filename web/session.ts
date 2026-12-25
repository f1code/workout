import type { PickedExercise, PickedSession, PickInput } from "../core/picker.ts";
import { type Exercise, type Session, SessionMinutes } from "../core/schema.ts";
import type { Change, StoredDoc } from "./store.ts";

export type CycleDoc = Extract<StoredDoc, { kind: "cycle" }>;
export type SessionDoc = Extract<StoredDoc, { kind: "session" }>;

const live = (docs: StoredDoc[]) => docs.filter((doc) => !doc.deleted);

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

export function unfinishedSession(docs: StoredDoc[]): SessionDoc | undefined {
  return sessions(docs).find(({ body }) => body.finishedAt === null);
}

export function lastMinutes(docs: StoredDoc[]): number {
  return sessions(docs)[0]?.body.pick.state.minutes ?? 30;
}

export function parseMinutes(text: string): number | undefined {
  // Number() alone takes "1e2" and "0x1E".
  return /^\s*\d+\s*$/.test(text) ? SessionMinutes.safeParse(Number(text)).data : undefined;
}

export function pickInput(
  docs: StoredDoc[],
  cycle: CycleDoc,
  now: number,
  seed: number,
): Omit<PickInput, "minutes"> {
  const library = live(docs)
    .filter((doc) => doc.kind === "exercise")
    .map(({ body }) => body);
  const ids = new Set(library.map(({ id }) => id));
  const prefix = cycle.id.replace("cycle:", "prescription:");
  const prescriptions = live(docs)
    .filter((doc) => doc.kind === "prescription")
    .filter(({ id }) => id.startsWith(`${prefix}:`))
    .map(({ body }) => body)
    // A backup's docs are checked one by one, so it can miss an exercise.
    .filter(({ exerciseId }) => ids.has(exerciseId));
  // No sets logged yet: task 11 adds history and position.
  return { cycle: { ...cycle.body, prescriptions }, library, history: [], cyclePosition: 0, now, seed };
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

/** Reuses the id of an unfinished session: it holds no logged sets until task 11. */
export function sessionChange({ docs, cycleId, input, picked, removed, startedAt }: Start): Change {
  const { cycle, cyclePosition, minutes, now, seed } = input;
  const restSec = new Map(cycle.prescriptions.map((p) => [p.exerciseId, p.restSec]));
  const body: Session = {
    startedAt,
    finishedAt: null,
    pick: { state: { cycleId, cyclePosition, minutes }, now, seed, pickerVersion: picked.pickerVersion },
    exercises: without(picked.exercises, removed).map(({ estimatedSeconds, ...exercise }) => ({
      ...exercise,
      restSec: restSec.get(exercise.exerciseId)!,
    })),
    removed: picked.exercises.map(({ exerciseId }) => exerciseId).filter((id) => removed.has(id)),
  };
  return { id: unfinishedSession(docs)?.id ?? `session:${crypto.randomUUID()}`, kind: "session", body };
}

export function doseText(
  { sets, target }: Pick<PickedExercise, "sets" | "target">,
  { measure, perSide }: Pick<Exercise, "measure" | "perSide">,
): string {
  const unit = measure === "duration" ? "s" : target === 1 ? "rep" : "reps";
  return `${sets} ${sets === 1 ? "set" : "sets"} of ${target} ${unit}${perSide ? ", each side" : ""}`;
}
