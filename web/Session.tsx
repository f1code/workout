import { type FocusEvent, type MouseEvent, type PointerEvent, type Ref, useEffect, useRef, useState } from "react";
import type { Exercise, LoggedSet, Session } from "../core/schema.ts";
import { HowToButton, HowToSheet } from "./HowTo.tsx";
import { BackButton, ExerciseGroups, SaveError } from "./Setup.tsx";
import {
  doseText,
  hasLoggedSets,
  libraryOf,
  loggedCount,
  loggedTotal,
  minutesLeft,
  nextOpen,
  openCount,
  parseSet,
  prefill,
  previousLog,
  type SessionExercise,
  type SetTexts,
  setText,
  textsOf,
} from "./session.ts";
import type { StoredDoc } from "./store.ts";
import { TimerBar } from "./TimerBar.tsx";
import { startWork, type Timer } from "./timer.ts";

const SCREEN_ON_MS = 15 * 60 * 1000;
const HOLD_MS = 800;

/** `texts`: set once the user types. `tried`: the user checked the row with an invalid value. */
type Draft = { texts?: SetTexts; tried?: boolean };

type SessionProps = {
  docs: StoredDoc[];
  session: Session;
  /** Last logged change. */
  updatedAt: number;
  timer: Timer | undefined;
  now: number;
  saveError: string | undefined;
  finishing: boolean;
  onLog: (exerciseId: string, log: SessionExercise["log"]) => void;
  onTimer: (timer: Timer | undefined) => void;
  onStop: () => void;
  onFinish: () => void;
  onDiscard: () => void;
};

export function SessionScreen(props: SessionProps) {
  const { docs, session, updatedAt, timer, now, saveError, finishing, onLog, onTimer, onStop, onFinish, onDiscard } = props;
  const { exercises } = session;
  const [current, setCurrent] = useState(() => exercises.find(openCount)?.exerciseId);
  // Here, not in the card: drafts survive its collapse.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [howTo, setHowTo] = useState<Exercise>();
  const nameRef = useRef<HTMLHeadingElement>(null);
  const finishRef = useRef<HTMLButtonElement>(null);

  useScreenOn(!!timer || now - updatedAt < SCREEN_ON_MS);

  const currentRow = exercises.find((e) => e.exerciseId === current);
  const open = currentRow ? openCount(currentRow) : 0;
  const lastCard = useRef({ current, open });
  useEffect(() => {
    const last = lastCard.current;
    lastCard.current = { current, open };
    if (current && current === last.current && last.open && !open) setCurrent(nextOpen(exercises, current));
  }, [current, open]);

  const focused = useRef<Element>(undefined);
  const lastCurrent = useRef(current);
  // The name, not an input: no keyboard pop-up.
  useEffect(() => {
    // Safari focuses no tapped button, so a new card counts too.
    const lost = current !== lastCurrent.current || focused.current?.isConnected === false;
    lastCurrent.current = current;
    if (lost && document.activeElement === document.body) (nameRef.current ?? finishRef.current!).focus();
  });

  const hasLog = hasLoggedSets(session);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The last press on Finish raised the discard dialog. */
  const held = useRef(false);
  const endHold = () => clearTimeout(hold.current);
  // Back during a hold must not raise the dialog on Home.
  useEffect(() => endHold, []);

  // A timer, not the press length at the click: phones may send no click after a hold.
  function startHold(event: PointerEvent) {
    // A second finger restarts the hold.
    endHold();
    held.current = false;
    if (!hasLog || finishing || event.button !== 0) return;
    hold.current = setTimeout(() => {
      held.current = true;
      const logged = loggedTotal(session);
      if (confirm(`Discard session? ${logged} logged ${logged === 1 ? "set" : "sets"} will not count.`)) onDiscard();
    }, HOLD_MS);
  }

  function finish(event: MouseEvent) {
    // A mouse release after a hold clicks. Detail 0 is a keyboard click: no pointerdown reset `held`.
    if (finishing || (held.current && event.detail)) return;
    const open = exercises.reduce((sum, e) => sum + openCount(e), 0);
    if (open && !confirm(`Finish? ${open} ${open === 1 ? "set" : "sets"} not logged.`)) return;
    onFinish();
  }

  return (
    <main
      onFocus={(event: FocusEvent) => (focused.current = event.target)}
      // React reports no blur when it removes the focused control.
      onBlur={() => (focused.current = undefined)}
    >
      <h1 tabIndex={-1}>Session</h1>
      {/* Inert: an edit saved after the finish would reopen the session. */}
      <div className="contents" inert={finishing}>
        <ExerciseGroups exercises={exercises}>
          {(row) => {
            const id = row.exerciseId;
            const exercise = docs.find((doc) => doc.kind === "exercise" && doc.body.id === id)!.body as Exercise;
            const previous = previousLog(docs, id);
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
                    {!previous.length && <span className="small badge">First time</span>}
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
                onHowTo={() => setHowTo(exercise)}
                draftOf={(index) => drafts[`${id}:${index}`] ?? {}}
                onDraft={(index, draft) => setDrafts((drafts) => ({ ...drafts, [`${id}:${index}`]: draft }))}
                onLog={(log) => onLog(id, log)}
                onStart={
                  timer?.kind === "work"
                    ? undefined
                    : (index, seconds) =>
                        onTimer(startWork({ exerciseId: id, index, seconds }, exercise.perSide, Date.now()))
                }
              />
            );
          }}
        </ExerciseGroups>
      </div>
      <div className="actions">
        <div className="start-row">
          <BackButton />
          <button
            ref={finishRef}
            className="btn btn-primary"
            disabled={!hasLog}
            aria-disabled={finishing}
            onClick={finish}
            onPointerDown={startHold}
            onPointerUp={endHold}
            onPointerLeave={endHold}
            onPointerCancel={endHold}
            // Android opens a menu on a long press.
            onContextMenu={(event) => event.preventDefault()}
          >
            {hasLog ? "Finish" : "Finish (no sets logged)"}
          </button>
        </div>
      </div>
      <div className="session-bar">
        {saveError && (
          <div className="session-error">
            <SaveError error={saveError} />
          </div>
        )}
        <TimerBar
          startedAt={session.startedAt}
          minutesLeft={minutesLeft(session, libraryOf(docs))}
          timer={timer}
          now={now}
          inert={finishing}
          onTimer={onTimer}
          onStop={onStop}
        />
      </div>
      {howTo && <HowToSheet exercise={howTo} onClose={() => setHowTo(undefined)} />}
    </main>
  );
}

function useScreenOn(on: boolean) {
  useEffect(() => {
    if (!on) return;
    let lock: WakeLockSentinel | undefined;
    let ended = false;
    async function request() {
      if (document.visibilityState !== "visible") return;
      try {
        lock = await navigator.wakeLock.request("screen");
        if (ended) await lock.release();
      } catch {
        // Unsupported, or refused on low battery.
      }
    }
    void request();
    // The browser drops the lock when the app goes to the back.
    document.addEventListener("visibilitychange", request);
    return () => {
      ended = true;
      document.removeEventListener("visibilitychange", request);
      void lock?.release();
    };
  }, [on]);
}

type CardProps = {
  nameRef: Ref<HTMLHeadingElement>;
  row: SessionExercise;
  exercise: Exercise;
  previous: SessionExercise["log"];
  onHowTo: () => void;
  draftOf: (index: number) => Draft;
  onDraft: (index: number, draft: Draft) => void;
  onLog: (log: SessionExercise["log"]) => void;
  /** Undefined while a countdown runs. */
  onStart: ((index: number, seconds: number) => void) | undefined;
};

function ExerciseCard(props: CardProps) {
  const { nameRef, row, exercise, previous, onHowTo, draftOf, onDraft, onLog, onStart } = props;
  const { log } = row;
  const { measure } = exercise;
  const cues = exercise.howTo.cues.slice(0, 3).join(", ");
  const weighted = measure === "weight_reps";
  const last = log.length - 1;
  const locked = log.length === 1 ? "only one" : log[last] ? "logged" : undefined;
  const rowClass = weighted ? "set-row set-row-weight" : "set-row";
  const textsAt = (index: number) => draftOf(index).texts ?? prefill(row, previous, index);
  const markInvalid = (index: number) => onDraft(index, { ...draftOf(index), tried: true });
  const next = log.indexOf(null);

  function startNext() {
    const { value } = parseSet(textsAt(next), measure);
    if (value === undefined) markInvalid(next);
    else onStart!(next, value);
  }

  return (
    <li className="card">
      <div>
        <h3 ref={nameRef} tabIndex={-1}>
          <HowToButton className="row-toggle how-to-name" onOpen={onHowTo}>
            {exercise.name}
          </HowToButton>
        </h3>
        <p className="small muted">{doseText(row, exercise)}</p>
        {cues && <p className="cue">{cues}</p>}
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
                texts={set ? textsOf(set) : textsAt(index)}
                tried={!!draftOf(index).tried}
                checked={!!set}
                onType={(texts) => onDraft(index, { ...draftOf(index), texts })}
                onInvalid={() => markInvalid(index)}
                onCheck={(set) => {
                  onDraft(index, {});
                  onLog(log.with(index, set));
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
      {measure === "duration" && onStart && next >= 0 && (
        <button className="btn" onClick={startNext}>
          Start set {next + 1}
        </button>
      )}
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
