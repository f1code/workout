import { type ReactNode, useState } from "react";
import { pick, type PickedExercise } from "../core/picker.ts";
import type { Exercise } from "../core/schema.ts";
import { ReloadButton } from "./ReloadButton.tsx";
import {
  type CycleDoc,
  doseText,
  lastMinutes,
  parseMinutes,
  pickInput,
  type SessionDoc,
  sessionChange,
  without,
} from "./session.ts";
import type { Change, StoredDoc } from "./store.ts";

const CHIPS = ["15", "30", "45", "60"];

type SetupProps = { docs: StoredDoc[]; cycle: CycleDoc; onStart: (session: Change) => Promise<void> };

export function Setup({ docs, cycle, onStart }: SetupProps) {
  // Fixed while the screen is open: the same minutes give the same session.
  const [base] = useState(() =>
    pickInput(docs, cycle, Date.now(), crypto.getRandomValues(new Uint32Array(1))[0]!),
  );
  const [text, setText] = useState(() => String(lastMinutes(docs)));
  const [custom, setCustom] = useState(!CHIPS.includes(text));
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const minutes = parseMinutes(text);
  const input = minutes === undefined ? undefined : { ...base, minutes };
  const picked = input && pick(input);
  const kept = picked ? without(picked.exercises, removed) : [];
  const seconds = kept.reduce((sum, { estimatedSeconds }) => sum + estimatedSeconds, 0);

  function toggle(id: string) {
    const next = new Set(removed);
    if (!next.delete(id)) next.add(id);
    setRemoved(next);
  }

  async function start() {
    if (!input || !picked) return;
    setSaving(true);
    setError(undefined);
    try {
      await onStart(sessionChange({ docs, cycleId: cycle.id, input, picked, removed, startedAt: Date.now() }));
    } catch (error) {
      setError((error as Error).message);
      setSaving(false);
    }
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
        {minutes === undefined
          ? "Enter whole minutes from 15 to 120."
          : kept.length
            ? `About ${Math.round(seconds / 60)} min`
            : "No exercises in this session."}
      </p>
      {picked && (
        <ExerciseGroups
          exercises={picked.exercises}
          library={base.library}
          removed={removed}
          action={({ id, name }) => {
            const label = removed.has(id) ? "Add back" : "Remove";
            return (
              <button className="btn btn-quiet" aria-label={`${label} ${name}`} onClick={() => toggle(id)}>
                {label}
              </button>
            );
          }}
        />
      )}
      <div className="actions actions-sticky">
        {error && (
          <>
            <p role="alert">Could not save the session. Reload and try again. ({error})</p>
            <ReloadButton />
          </>
        )}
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
    </main>
  );
}

function BackButton() {
  return (
    <button className="btn" onClick={() => history.back()}>
      Back
    </button>
  );
}

export function SessionScreen({ docs, session }: { docs: StoredDoc[]; session: SessionDoc }) {
  const library = docs.filter((doc) => doc.kind === "exercise").map(({ body }) => body);
  return (
    <main>
      <h1 tabIndex={-1}>Session</h1>
      <ExerciseGroups exercises={session.body.exercises} library={library} />
      <div className="actions">
        {/* Task 11 adds it. */}
        <p className="small muted">Set logging comes next</p>
        <BackButton />
      </div>
    </main>
  );
}

type Row = Pick<PickedExercise, "exerciseId" | "slot" | "sets" | "target">;
type GroupsProps = {
  exercises: Row[];
  library: Exercise[];
  removed?: ReadonlySet<string>;
  action?: (exercise: Exercise) => ReactNode;
};

const groupOf = ({ slot }: Row) => (slot === "warmup" ? "Warmup" : slot === "cooldown" ? "Cooldown" : "Main");

function ExerciseGroups({ exercises, library, removed, action }: GroupsProps) {
  const byId = new Map(library.map((exercise) => [exercise.id, exercise]));
  return ["Warmup", "Main", "Cooldown"].map((group) => {
    const rows = exercises.filter((row) => groupOf(row) === group);
    if (!rows.length) return null;
    return (
      <section key={group}>
        <h2>{group}</h2>
        <ol className="rows">
          {rows.map((row) => {
            const exercise = byId.get(row.exerciseId)!;
            const Name = removed?.has(exercise.id) ? "del" : "span";
            return (
              <li key={exercise.id}>
                <div>
                  <Name className="row-name">{exercise.name}</Name>
                  <p className="small muted">{doseText(row, exercise)}</p>
                </div>
                {action?.(exercise)}
              </li>
            );
          })}
        </ol>
      </section>
    );
  });
}
