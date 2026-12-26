import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import type { Exercise, LoggedSet, Session } from "../core/schema.ts";
import { HowToButton, HowToSheet } from "./HowTo.tsx";
import { BackButton, ExerciseGroups, SaveError } from "./Setup.tsx";
import {
  doseText,
  hasLoggedSets,
  loggedCount,
  nextOpen,
  openCount,
  parseSet,
  prefill,
  previousLog,
  type SessionExercise,
  type SetTexts,
  setText,
  textsOf,
  withLog,
} from "./session.ts";
import type { StoredDoc } from "./store.ts";

/** `texts`: set once the user types. `tried`: the user checked the row with an invalid value. */
type Draft = { texts?: SetTexts; tried?: boolean };

type SessionProps = {
  docs: StoredDoc[];
  session: Session;
  saveError: string | undefined;
  finishing: boolean;
  onEdit: (session: Session) => void;
  onFinish: () => void;
};

export function SessionScreen({ docs, session, saveError, finishing, onEdit, onFinish }: SessionProps) {
  const { exercises } = session;
  const [current, setCurrent] = useState(() => exercises.find(openCount)?.exerciseId);
  // Here, not in the card: drafts survive its collapse.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [howTo, setHowTo] = useState<Exercise>();
  const nameRef = useRef<HTMLHeadingElement>(null);
  const finishRef = useRef<HTMLButtonElement>(null);

  const lastCurrent = useRef(current);
  // The control that held focus is gone. The name, not an input: no keyboard pop-up.
  useEffect(() => {
    if (current === lastCurrent.current) return;
    lastCurrent.current = current;
    (current ? nameRef : finishRef).current!.focus();
  }, [current]);

  function edit(exerciseId: string, log: SessionExercise["log"]) {
    const next = withLog(session, exerciseId, log);
    onEdit(next);
    return next;
  }

  function finish() {
    if (finishing) return;
    const open = exercises.reduce((sum, e) => sum + openCount(e), 0);
    if (open && !confirm(`Finish? ${open} ${open === 1 ? "set" : "sets"} not logged.`)) return;
    onFinish();
  }

  const hasLog = hasLoggedSets(session);
  return (
    <main>
      <h1 tabIndex={-1}>Session</h1>
      {/* Inert: an edit saved after the finish would reopen the session. */}
      <div className="contents" inert={finishing}>
        <ExerciseGroups exercises={exercises}>
          {(row) => {
            const id = row.exerciseId;
            const exercise = docs.find((doc) => doc.kind === "exercise" && doc.body.id === id)!.body as Exercise;
            const previous = previousLog(docs, id);
            const badge = !previous.length && <span className="small badge">First time</span>;
            if (id !== current) {
              const logged = loggedCount(row);
              return (
                <li key={id}>
                  <button className="row-toggle" aria-expanded={false} onClick={() => setCurrent(id)}>
                    <span className="row-name">{exercise.name}</span>
                    <span className="small muted">{doseText(row, exercise)}</span>
                    {logged > 0 && (
                      <span className="small muted">
                        {logged} of {row.log.length} {row.log.length === 1 ? "set" : "sets"} logged
                      </span>
                    )}
                    {badge}
                  </button>
                </li>
              );
            }
            return (
              <ExerciseCard
                key={id}
                nameRef={nameRef}
                row={row}
                exercise={exercise}
                previous={previous}
                badge={badge}
                onHowTo={() => setHowTo(exercise)}
                draftOf={(index) => drafts[`${id}:${index}`] ?? {}}
                onDraft={(index, draft) => setDrafts((drafts) => ({ ...drafts, [`${id}:${index}`]: draft }))}
                onLog={(log) => edit(id, log)}
                onChecked={(log) => {
                  const next = edit(id, log);
                  if (!log.includes(null)) setCurrent(nextOpen(next.exercises, id));
                }}
              />
            );
          }}
        </ExerciseGroups>
      </div>
      <div className="actions">
        <div className="start-row">
          <BackButton />
          <button ref={finishRef} className="btn btn-primary" disabled={!hasLog} aria-disabled={finishing} onClick={finish}>
            {hasLog ? "Finish" : "Finish (no sets logged)"}
          </button>
        </div>
      </div>
      {saveError && (
        <div className="actions actions-sticky">
          <SaveError error={saveError} />
        </div>
      )}
      {howTo && <HowToSheet exercise={howTo} onClose={() => setHowTo(undefined)} />}
    </main>
  );
}

type CardProps = {
  nameRef: Ref<HTMLHeadingElement>;
  row: SessionExercise;
  exercise: Exercise;
  previous: SessionExercise["log"];
  badge: ReactNode;
  onHowTo: () => void;
  draftOf: (index: number) => Draft;
  onDraft: (index: number, draft: Draft) => void;
  onLog: (log: SessionExercise["log"]) => void;
  onChecked: (log: SessionExercise["log"]) => void;
};

function ExerciseCard(props: CardProps) {
  const { nameRef, row, exercise, previous, badge, onHowTo, draftOf, onDraft, onLog, onChecked } = props;
  const { log } = row;
  const { measure } = exercise;
  const [firstCue] = exercise.howTo.cues;
  const weighted = measure === "weight_reps";
  const last = log.length - 1;
  const locked = log.length === 1 ? "only one" : log[last] ? "logged" : undefined;
  const rowClass = weighted ? "set-row set-row-weight" : "set-row";
  return (
    <li className="card">
      <div>
        <h3 ref={nameRef} tabIndex={-1}>
          <HowToButton className="row-toggle how-to-name" onOpen={onHowTo}>
            {exercise.name}
          </HowToButton>
        </h3>
        <p className="small muted">{doseText(row, exercise)}</p>
        {badge}
        {firstCue && <p className="cue">{firstCue}</p>}
      </div>
      <div>
        <div className={`${rowClass} set-head`}>
          <span>#</span>
          <span>Last</span>
          {weighted && <span>kg</span>}
          <span>{measure === "duration" ? "Sec" : "Reps"}</span>
        </div>
        <ol className="sets">
          {log.map((set, index) => {
            const before = previous[index];
            return (
              <SetRow
                key={index}
                className={rowClass}
                number={index + 1}
                measure={measure}
                previous={before ? setText(before, measure) : "–"}
                texts={set ? textsOf(set) : (draftOf(index).texts ?? prefill(row, previous, index))}
                tried={!!draftOf(index).tried}
                checked={!!set}
                onType={(texts) => onDraft(index, { ...draftOf(index), texts })}
                onInvalid={() => onDraft(index, { ...draftOf(index), tried: true })}
                onCheck={(set) => {
                  onDraft(index, {});
                  onChecked(log.with(index, set));
                }}
                onUncheck={() => {
                  onDraft(index, { texts: textsOf(set!) });
                  onLog(log.with(index, null));
                }}
              />
            );
          })}
        </ol>
      </div>
      <div className="card-actions">
        <button className="btn btn-quiet" onClick={() => onLog([...log, null])}>
          Add a set
        </button>
        <button
          className="btn btn-quiet"
          // Not disabled: that drops the focus when the last tap locks it.
          aria-disabled={!!locked}
          onClick={() => {
            if (locked) return;
            onDraft(last, {});
            onLog(log.slice(0, -1));
          }}
        >
          Remove set{locked && ` (${locked})`}
        </button>
      </div>
    </li>
  );
}

type SetRowProps = {
  className: string;
  number: number;
  measure: Exercise["measure"];
  previous: string;
  texts: SetTexts;
  tried: boolean;
  checked: boolean;
  onType: (texts: SetTexts) => void;
  onInvalid: () => void;
  onCheck: (set: LoggedSet) => void;
  onUncheck: () => void;
};

function SetRow(props: SetRowProps) {
  const { className, number, measure, previous, texts, tried, checked, onType, onInvalid, onCheck, onUncheck } = props;
  const { weightKg, value } = parseSet(texts, measure);
  const unit = measure === "duration" ? "seconds" : "reps";
  const errors = [
    weightKg === undefined && "Enter a weight above 0 kg.",
    value === undefined && `Enter whole ${unit} above 0.`,
  ].filter(Boolean);
  const showErrors = tried && errors.length > 0;
  const errorId = `set-${number}-error`;

  function toggle() {
    if (checked) onUncheck();
    else if (weightKg === undefined || value === undefined) onInvalid();
    else onCheck({ weightKg, value });
  }

  const field = (key: keyof SetTexts, label: string, invalid: boolean) => (
    <input
      className="input"
      inputMode={key === "weight" ? "decimal" : "numeric"}
      aria-label={`Set ${number} ${label}`}
      aria-invalid={tried && invalid}
      aria-describedby={showErrors ? errorId : undefined}
      readOnly={checked}
      value={texts[key]}
      onChange={(event) => onType({ ...texts, [key]: event.target.value })}
      onFocus={(event) => event.target.select()}
    />
  );
  return (
    <li className={className}>
      <span>{number}</span>
      <span className="small muted">{previous}</span>
      {measure === "weight_reps" && field("weight", "weight in kg", weightKg === undefined)}
      {field("value", unit, value === undefined)}
      <input type="checkbox" className="check" aria-label={`Set ${number} logged`} checked={checked} onChange={toggle} />
      {showErrors && (
        <p id={errorId} role="alert" className="small invalid">
          {errors.join(" ")}
        </p>
      )}
    </li>
  );
}
