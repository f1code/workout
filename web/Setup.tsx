import { type ReactNode, useState } from "react";
import { pick, type PickedExercise, swapCandidates } from "../core/picker.ts";
import type { Exercise } from "../core/schema.ts";
import { HowToSheet } from "./HowTo.tsx";
import { ReloadButton } from "./ReloadButton.tsx";
import { CloseButton, Sheet, SheetOpener } from "./Sheet.tsx";
import {
  applySwaps,
  type CycleDoc,
  doseText,
  type Draw,
  lastMinutes,
  libraryOf,
  mainIds,
  parseMinutes,
  pickInput,
  reshuffle,
  type SessionChange,
  sessionChange,
  type Swaps,
  without,
} from "./session.ts";
import type { StoredDoc } from "./store.ts";

const CHIPS = ["15", "30", "45", "60"];

const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!;

type SetupProps = {
  docs: StoredDoc[];
  cycle: CycleDoc;
  saveError: string | undefined;
  onStart: (session: SessionChange) => Promise<void>;
};

export function Setup({ docs, cycle, saveError, onStart }: SetupProps) {
  // Fixed while the screen is open: until a reshuffle the same minutes give the same session.
  const [opened] = useState({ docs, cycle });
  const [draw, setDraw] = useState<Draw>(() => ({ now: Date.now(), seed: randomSeed() }));
  const [text, setText] = useState(() => String(lastMinutes(docs)));
  const [custom, setCustom] = useState(!CHIPS.includes(text));
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [swaps, setSwaps] = useState<Swaps>(new Map());
  const [reshuffledAt, setReshuffledAt] = useState<number>();
  const [howTo, setHowTo] = useState<Exercise>();
  /** `proposedId` of the row whose sheet is open: the row's exercise changes under it. */
  const [swapping, setSwapping] = useState<string>();
  const [saving, setSaving] = useState(false);

  const library = libraryOf(opened.docs);
  const minutes = parseMinutes(text);
  const input = minutes === undefined ? undefined : { ...pickInput(opened.docs, opened.cycle, draw), minutes };
  const picked = input && pick(input);
  const swapped = applySwaps(picked?.exercises ?? [], swaps);
  const { rows, applied } = swapped;
  const kept = without(rows, removed);
  const seconds = kept.reduce((sum, { estimatedSeconds }) => sum + estimatedSeconds, 0);

  const lastShown = draw.shown?.at(-1);
  // The picker compares with the last proposal at any minutes; the line answers the tap.
  const nothingNew =
    picked && lastShown && minutes === reshuffledAt && mainIds(picked.exercises).every((id) => lastShown.includes(id));
  const estimate = kept.length ? `About ${Math.round(seconds / 60)} min` : "No exercises in this session";
  const ending = nothingNew ? ". Reshuffle found no other main exercise." : kept.length ? "" : ".";
  const status = estimate + ending;

  const exerciseOf = (id: string) => library.find((e) => e.id === id)!;
  const candidatesFor = (id: string) => swapCandidates(input!, kept, id, [...removed, ...swaps.keys()]);
  const swappedFrom = (id: string) => applied.find(({ to }) => to === id)?.from;
  // Not `rows`: Remove can come between the dialog closing and its close event.
  const swapRow = kept.find(({ proposedId }) => proposedId === swapping);

  function swap(from: string, to: PickedExercise | undefined) {
    const next = new Map(swaps);
    if (to) next.set(from, to);
    else next.delete(from);
    setSwaps(next);
  }

  function reshuffleAll() {
    setDraw(reshuffle(draw, randomSeed(), picked!.exercises, removed, swaps));
    setReshuffledAt(minutes);
    setRemoved(new Set());
    setSwaps(new Map());
  }

  function toggle(id: string) {
    const next = new Set(removed);
    if (!next.delete(id)) next.add(id);
    setRemoved(next);
  }

  async function start() {
    if (!input || !picked) return;
    setSaving(true);
    await onStart(sessionChange({ docs, cycleId: opened.cycle.id, draw, input, picked, swapped, removed, startedAt: Date.now() }));
    setSaving(false);
  }

  return (
    <main>
      <h1 tabIndex={-1}>Set up session</h1>
      <fieldset className="minutes">
        <legend>Minutes</legend>
        <div className="chips">
          {CHIPS.map((chip) => (
            <label key={chip} className="chip">
              <input
                type="radio"
                name="minutes"
                checked={!custom && text === chip}
                onChange={() => {
                  setText(chip);
                  setCustom(false);
                }}
              />
              {chip}
            </label>
          ))}
          <label className="chip">
            <input type="radio" name="minutes" checked={custom} onChange={() => setCustom(true)} />
            Custom
          </label>
        </div>
        {custom && (
          <input
            className="input"
            inputMode="numeric"
            aria-label="Custom minutes"
            aria-describedby="setup-status"
            aria-invalid={minutes === undefined}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onFocus={(event) => event.target.select()}
          />
        )}
      </fieldset>
      <p id="setup-status" role="status" className={minutes === undefined ? "invalid" : undefined}>
        {/* A new node on each reshuffle: screen readers announce it even when the text stays. */}
        <span key={draw.seed}>{minutes === undefined ? "Enter whole minutes from 15 to 120." : status}</span>
      </p>
      <button className="btn" disabled={!picked} onClick={reshuffleAll}>
        {picked ? "Reshuffle" : "Reshuffle (check minutes)"}
      </button>
      {picked && (
        <ExerciseGroups exercises={rows}>
          {(row) => {
            const exercise = exerciseOf(row.exerciseId);
            const { id, name } = exercise;
            const [Name, label] = removed.has(id) ? (["del", "Add back"] as const) : (["span", "Remove"] as const);
            const canSwap = !removed.has(id) && (swappedFrom(id) || candidatesFor(id).length > 0);
            return (
              <li key={row.proposedId}>
                <SheetOpener className="row-toggle" onOpen={() => setHowTo(exercise)}>
                  <Name className="row-name how-to-name">{name}</Name>
                  <span className="small muted">{doseText(row, exercise)}</span>
                </SheetOpener>
                <div className="row-actions">
                  {!removed.has(id) && (
                    <SheetOpener
                      className="btn btn-quiet"
                      aria-label={`${canSwap ? "Swap" : "No swap for"} ${name}`}
                      disabled={!canSwap}
                      onOpen={() => setSwapping(row.proposedId)}
                    >
                      {canSwap ? "Swap" : "No swap"}
                    </SheetOpener>
                  )}
                  <button className="btn btn-quiet" aria-label={`${label} ${name}`} onClick={() => toggle(id)}>
                    {label}
                  </button>
                </div>
              </li>
            );
          }}
        </ExerciseGroups>
      )}
      <div className="actions actions-sticky">
        {saveError && <SaveError error={saveError} />}
        <div className="start-row">
          <BackButton />
          <button
            className="btn btn-primary"
            disabled={!kept.length || saving}
            aria-describedby="setup-status"
            onClick={start}
          >
            {minutes === undefined ? "Start (check minutes)" : kept.length ? "Start" : "Start (no exercises)"}
          </button>
        </div>
      </div>
      {howTo && <HowToSheet exercise={howTo} onClose={() => setHowTo(undefined)} />}
      {swapRow && (
        <SwapSheet
          exercise={exerciseOf(swapRow.exerciseId)}
          candidates={candidatesFor(swapRow.exerciseId).map((row) => ({ row, exercise: exerciseOf(row.exerciseId) }))}
          swappedOut={library.find(({ id }) => id === swappedFrom(swapRow.exerciseId))}
          onSwap={(to) => swap(swapRow.exerciseId, to)}
          onSwapBack={() => swap(swappedFrom(swapRow.exerciseId)!, undefined)}
          onClose={() => setSwapping(undefined)}
        />
      )}
    </main>
  );
}

type SwapProps<Row> = {
  exercise: Exercise;
  candidates: { row: Row; exercise: Exercise }[];
  swappedOut: Exercise | undefined;
  onSwap: (to: Row) => void;
  onSwapBack: () => void;
  onClose: () => void;
};

export function SwapSheet<Row extends Parameters<typeof doseText>[0]>({
  exercise,
  candidates,
  swappedOut,
  onSwap,
  onSwapBack,
  onClose,
}: SwapProps<Row>) {
  const back = swappedOut && (
    <CloseButton className="btn" onPick={onSwapBack}>
      Swap back to {swappedOut.name}
    </CloseButton>
  );
  return (
    <Sheet title={`Swap ${exercise.name}`} action={back} onClose={onClose}>
      {candidates.map(({ row, exercise }) => (
        <CloseButton key={exercise.id} className="btn candidate" onPick={() => onSwap(row)}>
          <span>{exercise.name}</span>
          <span className="small muted">{doseText(row, exercise)}</span>
        </CloseButton>
      ))}
    </Sheet>
  );
}

export function SaveError({ error }: { error: string }) {
  return (
    <>
      <p role="alert">Could not save the session. Reload and try again. ({error})</p>
      <ReloadButton />
    </>
  );
}

export function BackButton() {
  return (
    <button className="btn" onClick={() => history.back()}>
      Back
    </button>
  );
}

const groupOf = ({ slot }: Pick<PickedExercise, "slot">) =>
  slot === "warmup" ? "Warmup" : slot === "cooldown" ? "Cooldown" : "Main";

type GroupsProps<Row> = { exercises: Row[]; heading?: "h2" | "h3"; children: (row: Row) => ReactNode };

/** `children` renders one exercise as an `li`. */
export function ExerciseGroups<Row extends Pick<PickedExercise, "slot">>({
  exercises,
  heading: Heading = "h2",
  children,
}: GroupsProps<Row>) {
  return ["Warmup", "Main", "Cooldown"].map((group) => {
    const rows = exercises.filter((row) => groupOf(row) === group);
    if (!rows.length) return null;
    return (
      <section key={group}>
        <Heading>{group}</Heading>
        <ol className="rows">{rows.map(children)}</ol>
      </section>
    );
  });
}
