import { cyclePosition, trainedMinutes } from "../core/estimate.ts";
import { type HistorySession, pick, type PickedSession, type PickInput } from "../core/picker.ts";
import { loadsFor } from "../core/progression.ts";
import { type CycleFile, isWeighted, type LoggedSet } from "../core/schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 1);

export type Picker = (input: PickInput) => PickedSession;
export type SimulatedSession = { input: PickInput; session: PickedSession };
/** `[days since last session, minutes]`, repeating until the cycle ends. */
export type Schedule = [days: number, minutes: number][];

export const SCHEDULES: Record<string, Schedule> = {
  "3×/week": [[2, 45], [2, 45], [3, 45]],
  "5×/week": [[1, 25], [1, 25], [1, 25], [1, 25], [3, 25]],
  daily: [[1, 15]],
  erratic: [[1, 60], [10, 20]],
  mixed: [[2, 30], [1, 15], [2, 60], [1, 20], [1, 45], [3, 120]],
};

export const fixedLength = (minutes: number): Schedule => [[1, minutes], [2, minutes], [3, minutes], [4, minutes]];

/** PRD §9.1. The user completes every set at target; a first load is the lightest listed. */
export function simulate(
  { cycle, library, profile }: CycleFile,
  schedule: Schedule,
  seed: number,
  picker: Picker = pick,
): SimulatedSession[] {
  const restSec = new Map(cycle.prescriptions.map((p) => [p.exerciseId, p.restSec]));
  const sessions: SimulatedSession[] = [];
  const trained: number[] = [];
  let history: HistorySession[] = [];
  let now = START;
  for (let position = 0; position < cycle.totalMinutes; position = cyclePosition(trained, 0)) {
    const n = sessions.length;
    const [days, minutes] = schedule[n % schedule.length]!;
    now += days * DAY_MS;
    const input = { cycle, library, profile, history, cyclePosition: position, minutes, now, seed: seed * 1000 + n };
    const session = picker(input);
    const exercises = session.exercises.map(({ exerciseId, slot, sets, target, weightKg }) => {
      const exercise = library.find((e) => e.id === exerciseId)!;
      const first = isWeighted(exercise.measure) ? loadsFor(exercise, profile.equipment)[0] : undefined;
      const set: LoggedSet = { value: target, weightKg: weightKg ?? first ?? null };
      return { exerciseId, slot, restSec: restSec.get(exerciseId)!, sets: Array<LoggedSet>(sets).fill(set) };
    });
    const values = exercises.map((e) => ({ ...e, sets: e.sets.map(({ value }) => value) }));
    const added = trainedMinutes(values, library);
    if (!added) throw new Error(`seed ${seed}, session ${n + 1} trains nothing: the cycle would never end`);
    sessions.push({ input, session });
    trained.push(added);
    history = [...history, { startedAt: now, exercises }];
  }
  return sessions;
}
