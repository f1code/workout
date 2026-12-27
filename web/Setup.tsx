import { type ReactNode, useEffect, useState } from "react";
import { pick, type PickedExercise, swapCandidates } from "../core/picker.ts";
import type { Exercise } from "../core/schema.ts";
import { agreesToBan, BanSheet, banToday } from "./Ban.tsx";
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
  type Mark,
  parseMinutes,
  pickInput,
  reshuffle,
  type SessionChange,
  sessionChange,
  type Swaps,
  whyOf,
  without,
} from "./session.ts";
import type { StoredDoc } from "./store.ts";

const CHIPS = ["15", "30", "45", "60"];

const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!;

type SetupProps = {
  docs: StoredDoc[];
  cycle: CycleDoc;
  saveError: string | undefined;
  markError: string | undefined;
  onMark: (exerciseId: string, mark: Mark) => void;
  onStart: (session: SessionChange) => Promise<void>;
};

export function Setup({ docs, cycle, saveError, markError, onMark, onStart }: SetupProps) {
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
  /** Exercise id. */
  const [banning, setBanning] = useState<string>();
  const [saving, setSaving] = useState(false);

  // The ban can disable the Swap button that opened the sheet.
  useEffect(() => {
    if (!banning) return;
    return () => {
      if (document.activeElement === document.body) document.querySelector("h1")?.focus();
    };
  }, [banning]);

  const library = libraryOf(opened.docs);
  // From the live docs: `opened` misses a ban made on this screen.
  const banned = libraryOf(docs).filter((e) => e.ban && !library.find(({ id }) => id === e.id)?.ban).map(({ id }) => id);
  const out = new Set([...removed, ...banned]);
  const minutes = parseMinutes(text);
  const input = minutes === undefined ? undefined : { ...pickInput(opened.docs, opened.cycle, draw), minutes };
  const picked = input && pick(input);
  const swapped = applySwaps(picked?.exercises ?? [], swaps);
  const { rows, applied } = swapped;
  const kept = without(rows, out);
  const seconds = kept.reduce((sum, { estimatedSeconds }) => sum + estimatedSeconds, 0);

  const lastShown = draw.shown?.at(-1);
  // The picker compares with the last proposal at any minutes; the line answers the tap.
  const nothingNew =
    picked && lastShown && minutes === reshuffledAt && mainIds(picked.exercises).every((id) => lastShown.includes(id));
  const estimate = kept.length ? `About ${Math.round(seconds / 60)} min` : "No exercises in this session";
  const ending = nothingNew ? ". Reshuffle found no other main exercise." : kept.length ? "" : ".";
  const status = estimate + ending;

  // Not under the sheet: screen readers would miss it.
  const error = saveError ?? (banning ? undefined : markError);

  const exerciseOf = (id: string) => library.find((e) => e.id === id)!;
  const candidatesFor = (id: string) => swapCandidates(input!, kept, id, [...out, ...swaps.keys()]);
  const swappedFrom = (id: string) => applied.find(({ from, to }) => to === id && !banned.includes(from))?.from;
  // Not `rows`: Remove can come between the dialog closing and its close event.
  const swapRow = kept.find(({ proposedId }) => proposedId === swapping);

  function swap(from: string, to: PickedExercise | undefined) {
    const next = new Map(swaps);
    if (to) next.set(from, to);
    else next.delete(from);
    setSwaps(next);
  }

  function reshuffleAll() {
    setDraw(reshuffle(draw, randomSeed(), picked!.exercises, out, swaps));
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
    await onStart(sessionChange({ docs, cycleId: opened.cycle.id, draw, input, picked, swapped, removed: out, startedAt: Date.now() }));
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
            const [Name, label] = out.has(id) ? (["del", "Add back"] as const) : (["span", "Remove"] as const);
            const canSwap = !out.has(id) && (swappedFrom(id) || candidatesFor(id).length > 0);
            return (
              <li key={row.proposedId}>
                <SheetOpener className="row-toggle" onOpen={() => setHowTo(exercise)}>
                  <Name className="row-name how-to-name">{name}</Name>
                  <span className="small muted">{doseText(row, exercise)}</span>
                </SheetOpener>
                <div className="row-actions">
                  {!out.has(id) && (
                    <SheetOpener
                      className="btn btn-quiet"
                      aria-label={`${canSwap ? "Swap" : "No swap for"} ${name}`}
                      disabled={!canSwap}
                      onOpen={() => setSwapping(row.proposedId)}
                    >
                      {canSwap ? "Swap" : "No swap"}
                    </SheetOpener>
                  )}
                  {!banned.includes(id) && (
                    <button className="btn btn-quiet" aria-label={`${label} ${name}`} onClick={() => toggle(id)}>
                      {label}
                    </button>
                  )}
                </div>
              </li>
            );
          }}
        </ExerciseGroups>
      )}
      <div className="actions actions-sticky">
        {error && <SaveError error={error} />}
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
      {howTo && (
        <HowToSheet
          exercise={howTo}
          why={whyOf(docs, opened.cycle.id, howTo.id)}
          onClose={() => setHowTo(undefined)}
        />
      )}
      {swapRow && (
        <SwapSheet
          exercise={exerciseOf(swapRow.exerciseId)}
          candidates={candidatesFor(swapRow.exerciseId).map((row) => ({ row, exercise: exerciseOf(row.exerciseId) }))}
          swappedOut={library.find(({ id }) => id === swappedFrom(swapRow.exerciseId))}
          onSwap={(to) => {
            const { exerciseId } = swapRow;
            swap(exerciseId, to);
            if (!agreesToBan(docs, exerciseOf(exerciseId), applied)) return;
            onMark(exerciseId, { ban: banToday() });
            setSwapping(undefined);
            setBanning(exerciseId);
          }}
          onSwapBack={() => swap(swappedFrom(swapRow.exerciseId)!, undefined)}
          onClose={() => setSwapping(undefined)}
        />
      )}
      {banning && (
        <BanSheet
          exercise={libraryOf(docs).find(({ id }) => id === banning)!}
          onMark={onMark}
          onRestore={() => onMark(banning, { ban: null })}
          onClose={() => setBanning(undefined)}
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
      <p role="alert">Could not save. Reload and try again. ({error})</p>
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
