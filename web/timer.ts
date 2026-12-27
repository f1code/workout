import { z } from "zod";
import { LoggedSet, type Session } from "../core/schema.ts";
import { hasLoggedSets, IDLE_MS, loggedCount, openCount, type SessionDoc, type SessionExercise, withLog } from "./session.ts";

const LEAD_IN_MS = 5_000;
/** Later than this, the app was suspended and a beep would mislead. */
const LATE_MS = 2_000;

/** Times are epoch ms. `side`: 1 = left, 2 = right, null unless the exercise is per side. */
const Timer = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("rest"), endsAt: z.int() }),
  z.strictObject({
    kind: z.literal("work"),
    exerciseId: z.string(),
    index: z.int().nonnegative(),
    seconds: z.int().positive(),
    /** From Start. Absent in timers saved by older versions. */
    weightKg: LoggedSet.shape.weightKg.default(null),
    side: z.literal([1, 2]).nullable(),
    /** The right side is checked: the left run logs the set. Absent in timers saved by older versions. */
    otherDone: z.boolean().optional(),
    /** The lead-in runs before it. */
    startsAt: z.int(),
  }),
]);
export type Timer = z.infer<typeof Timer>;
export type Work = Extract<Timer, { kind: "work" }>;

/** `seconds`: log the running set with them. Else `timer` comes next. */
export type Step = { at: number; seconds?: number; timer?: Timer };

export const startWork = (run: Omit<Work, "kind" | "startsAt">, now: number): Work => ({
  kind: "work",
  ...run,
  startsAt: now + LEAD_IN_MS,
});

function endRun(work: Work, seconds: number, at: number): Step {
  if (work.side === 1 && !work.otherDone) return { at, timer: { ...work, seconds, side: 2, startsAt: at + LEAD_IN_MS } };
  return { at, seconds };
}

/** Undefined until the timer reaches zero. */
export function stepAt(timer: Timer, now: number): Step | undefined {
  const at = timer.kind === "rest" ? timer.endsAt : timer.startsAt + timer.seconds * 1000;
  if (now < at) return;
  return timer.kind === "rest" ? { at } : endRun(timer, timer.seconds, at);
}

export function stopWork(work: Work, now: number): Step {
  const elapsed = Math.floor((now - work.startsAt) / 1000);
  return stepAt(work, now) ?? (elapsed < 1 ? { at: now } : endRun(work, elapsed, now));
}

export function shiftRest(endsAt: number, seconds: number, now: number): Timer | undefined {
  const shifted = endsAt + seconds * 1000;
  return shifted > now ? { kind: "rest", endsAt: shifted } : undefined;
}

const runningSet = ({ exercises }: Session, { exerciseId, index }: Work) =>
  exercises.find((e) => e.exerciseId === exerciseId && !e.skipped)?.log[index];

/** The unfinished session and its timer. */
export type Run = { doc: SessionDoc; timer: Timer | undefined };

export function logSets({ doc, timer }: Run, exerciseId: string, log: SessionExercise["log"], at: number): Run {
  const before = doc.body.exercises.find((e) => e.exerciseId === exerciseId)!;
  const body = withLog(doc.body, exerciseId, log);
  const withTimer = (next: Timer | undefined): Run => ({ doc: { ...doc, body, updatedAt: at }, timer: next });
  if (timer?.kind === "work" && runningSet(body, timer) === null) return withTimer(timer);
  const checked = loggedCount({ ...before, log }) > loggedCount(before);
  if (!checked) return withTimer(timer?.kind === "rest" ? timer : undefined);
  const rests = before.restSec && body.exercises.some(openCount);
  return withTimer(rests ? { kind: "rest", endsAt: at + before.restSec * 1000 } : undefined);
}

/** After a swap, a skip or an add back. A countdown of an exercise gone or skipped stops and logs nothing. */
export function applyEdit({ doc, timer }: Run, body: Session, at: number): Run {
  const runs = timer?.kind === "work" ? runningSet(body, timer) === null : body.exercises.some(openCount);
  return { doc: { ...doc, body, updatedAt: at }, timer: runs ? timer : undefined };
}

export function applyStep(run: Run, { at, seconds, timer: next }: Step): Run {
  const { doc, timer } = run;
  if (timer?.kind !== "work" || !seconds) return { doc, timer: next };
  const { log } = doc.body.exercises.find((e) => e.exerciseId === timer.exerciseId)!;
  return logSets(run, timer.exerciseId, log.with(timer.index, { weightKg: timer.weightKg, value: seconds }), at);
}

/**
 * Finish time of a session idle for 12 hours. Waits for the timer: an ended countdown logs its set first.
 * Without logged sets it stays open: Start overwrites it.
 */
export const closesAt = ({ doc: { body, updatedAt }, timer }: Run, now: number) =>
  !timer && hasLoggedSets(body) && now - updatedAt >= IDLE_MS ? updatedAt : undefined;

/** What the bar counts down to. */
export const countsTo = (timer: Timer, now: number) =>
  timer.kind === "rest"
    ? timer.endsAt
    : now < timer.startsAt
      ? timer.startsAt
      : timer.startsAt + timer.seconds * 1000;

export function timerLabel(timer: Timer, now: number): string {
  if (timer.kind === "rest") return "Rest";
  if (now < timer.startsAt) return "Get ready";
  return `Set ${timer.index + 1}${timer.side ? `, ${timer.side === 1 ? "left" : "right"} side` : ""}`;
}

/** "0:05", "24:10", "1:04:10". */
export function clockText(seconds: number): string {
  const whole = Math.max(0, seconds);
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, Math.floor(whole % 60)];
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** `lastTick`: the previous `now`. */
export function beepsAt(timer: Timer, lastTick: number, now: number): 0 | 1 | 2 {
  const zero = stepAt(timer, now);
  if (zero) return now - zero.at <= LATE_MS ? 2 : 0;
  if (timer.kind === "rest" || lastTick >= timer.startsAt || now < timer.startsAt) return 0;
  return now - timer.startsAt <= LATE_MS ? 1 : 0;
}

const KEY = "timer";

export function loadTimer(session: Session | undefined): Timer | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY)!);
    if (!session || saved.startedAt !== session.startedAt) return;
    const timer = Timer.parse(saved.timer);
    // The app can die between the save of the set and the save of the timer.
    return timer.kind === "work" && runningSet(session, timer) !== null ? undefined : timer;
  } catch {
    return;
  }
}

export function saveTimer({ startedAt }: Session, timer: Timer | undefined) {
  try {
    if (timer) localStorage.setItem(KEY, JSON.stringify({ startedAt, timer }));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked or full: the timer still runs until the app closes.
  }
}

const SOUND_OFF_MS = 1_000;

let audio: AudioContext | undefined;
/** The audio clock when it last moved. iOS can stop it and still say "running". */
let heard = { clock: 0, at: 0 };
/** Since the last return to the front, or on this context. */
let restarted = false;

/** Call it on every tick: it compares the audio clock with the last call. */
export function isSoundOff(now: number): boolean {
  // No notice: a tap could not help.
  if (typeof AudioContext === "undefined") return false;
  if (!audio) return true;
  if (audio.state === "running" && audio.currentTime !== heard.clock) heard = { clock: audio.currentTime, at: now };
  return now - heard.at >= SOUND_OFF_MS;
}

/** On return to the front. The context gets a second to recover. */
export function resumeSound(now: number) {
  heard.at = now;
  restarted = false;
  audio?.resume().catch(() => {});
}

/**
 * Call it on every tick. After an app switch iOS can say "running" with a stopped clock: `resume()` alone does nothing then.
 * One try: iOS may refuse without a tap, and a loop could keep the sound dead.
 */
export function restartSound(now: number) {
  if (restarted || audio?.state !== "running" || !isSoundOff(now)) return;
  restarted = true;
  // The notice waits for the result.
  heard.at = now;
  const stopped = audio;
  stopped.suspend().then(() => stopped.resume()).catch(() => {});
}

/** Browsers start sound only from a tap. After another app took the audio, iOS may never resume a context: a new one replaces it. */
export function unlockSound(now: number) {
  try {
    if (isSoundOff(now)) {
      const dead = audio;
      audio = undefined;
      dead?.close().catch(() => {});
      audio = new AudioContext();
      heard = { clock: audio.currentTime, at: now };
      restarted = false;
    }
    audio?.resume().catch(() => {});
  } catch {
    // The timer runs without sound.
  }
}

/** Temporary, for the phone test of task 48. */
export const soundReport = () => (audio ? `${audio.state}, clock ${audio.currentTime.toFixed(1)}${restarted ? ", restarted" : ""}` : "no context");

export function signal(beeps: 1 | 2, now: number) {
  if (beeps === 2) navigator.vibrate?.([200, 150, 200]);
  // A suspended context would play the beeps on resume, too late.
  if (isSoundOff(now) || audio?.state !== "running") return;
  for (let i = 0; i < beeps; i++) {
    const beep = audio.createOscillator();
    beep.frequency.value = 880;
    beep.connect(audio.destination);
    beep.start(audio.currentTime + i * 0.35);
    beep.stop(audio.currentTime + i * 0.35 + 0.2);
    // A clock that has just stopped would play it when it moves again.
    setTimeout(() => beep.disconnect(), 1_000);
  }
}
