import { type FocusEvent, type Ref, useEffect, useRef, useState } from "react";
import { type Exercise, isTimed, isWeighted, type LoggedSet, type Session } from "../core/schema.ts";
import { agreesToBan, BanSheet, banToday } from "./Ban.tsx";
import { HowToSheet } from "./HowTo.tsx";
import { BackButton, ExerciseGroups, SaveError, SwapSheet } from "./Setup.tsx";
import {
  addBack,
  doseText,
  hasLoggedSets,
  libraryOf,
  loggedCount,
  type Mark,
  minutesLeft,
  nextOpen,
  openCount,
  openTotal,
  parseSet,
  prefill,
  previousLog,
  type SessionExercise,
  type SetTexts,
  setText,
  skip,
  swapIn,
  swapOptions,
  textsOf,
  whyOf,
} from "./session.ts";
import { CloseButton, SheetOpener } from "./Sheet.tsx";
import type { StoredDoc } from "./store.ts";
import { TimerBar } from "./TimerBar.tsx";
import { startWork, type Timer } from "./timer.ts";

const SCREEN_ON_MS = 15 * 60 * 1000;

/** 1 = left, 2 = right. */
type Side = 1 | 2;

/** `texts`: set once the user types. `tried`: the user checked the row with an invalid value. `done`: the one side checked. */
type Draft = { texts?: SetTexts; tried?: boolean; done?: Side | undefined };

type SheetKind = "how-to" | "swap" | "ban";

type SessionProps = {
  docs: StoredDoc[];
  session: Session;
  /** Last change: a logged set, a swap, a skip or an add back. */
  updatedAt: number;
  timer: Timer | undefined;
  now: number;
  soundOff: boolean;
  saveError: string | undefined;
  /** A failed star or ban. */
  markError: string | undefined;
  finishing: boolean;
  onLog: (exerciseId: string, log: SessionExercise["log"]) => void;
  /** A swap, a skip or an add back. */
  onEdit: (session: Session) => void;
  onMark: (exerciseId: string, mark: Mark) => void;
  onTimer: (timer: Timer | undefined) => void;
  onStop: () => void;
  onFinish: () => void;
};

export function SessionScreen(props: SessionProps) {
  const { docs, session, updatedAt, timer, now, soundOff, saveError, markError, finishing } = props;
  const { onLog, onEdit, onMark, onTimer, onStop, onFinish } = props;
  const { exercises } = session;
  const [current, setCurrent] = useState(() => exercises.find(openCount)?.exerciseId);
  // Here, not in the card: drafts survive its collapse.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  /** One at a time: the back gesture closes the first open dialog. */
  const [sheet, setSheet] = useState<{ kind: SheetKind; exerciseId: string }>();
  const nameRef = useRef<HTMLHeadingElement>(null);
  const finishRef = useRef<HTMLButtonElement>(null);

  // Also after a visit to Home, which drops the drafts.
  useEffect(() => {
    if (timer?.kind !== "work") return;
    const { exerciseId, index, seconds, weightKg, side, otherDone } = timer;
    const done = side === 2 ? 1 : otherDone ? 2 : undefined;
    if (!done && weightKg === null) return;
    const texts = textsOf({ weightKg, value: seconds });
    setDrafts((drafts) => ({ ...drafts, [`${exerciseId}:${index}`]: { texts, done } }));
  }, [timer]);

  useScreenOn(!!timer || now - updatedAt < SCREEN_ON_MS);

  const currentRow = exercises.find((e) => e.exerciseId === current);
  const open = currentRow ? openCount(currentRow) : 0;
  const lastCard = useRef({ current, open });
  useEffect(() => {
    const last = lastCard.current;
    lastCard.current = { current, open };
    if (current && current === last.current && last.open && !open) setCurrent(nextOpen(exercises, current));
  }, [current, open]);

  const sheetRow = exercises.find((e) => e.exerciseId === sheet?.exerciseId);
  // A countdown can log a set under the open sheet.
  const swapRow = sheet?.kind === "swap" && sheetRow && !loggedCount(sheetRow) ? sheetRow : undefined;
  useEffect(() => {
    // Else the sheet comes back once the set is unchecked.
    if (sheet?.kind === "swap" && !swapRow) setSheet(undefined);
  }, [sheet, swapRow]);

  const hasLog = hasLoggedSets(session);
  const focused = useRef<Element>(undefined);
  const lastCurrent = useRef(current);
  const hadSheet = useRef(false);
  /** The close event can come before the render that shows the row added back. */
  const restored = useRef(false);
  // The name, not an input: no keyboard pop-up.
  useEffect(() => {
    if (sheet) {
      hadSheet.current = true;
      return;
    }
    // Safari focuses no tapped button, so a new card counts too. The control that opened a sheet can be gone.
    const lost = hadSheet.current || current !== lastCurrent.current || focused.current?.isConnected === false;
    hadSheet.current = false;
    lastCurrent.current = current;
    if (lost && document.activeElement === document.body) {
      (nameRef.current ?? (hasLog ? finishRef.current : document.querySelector("h1"))!).focus();
    }
  });

  // Not under a sheet: screen readers would miss it.
  const error = saveError ?? (sheet ? undefined : markError);

  function finish() {
    if (finishing) return;
    const open = openTotal(session);
    if (open && !confirm(`Finish? ${open} ${open === 1 ? "set" : "sets"} not logged.`)) return;
    onFinish();
  }

  const exerciseOf = (id: string) =>
    docs.find((doc) => doc.kind === "exercise" && doc.body.id === id)!.body as Exercise;
  const openSheet = (kind: SheetKind, exerciseId: string) => setSheet({ kind, exerciseId });
  // The how-to's close event can come after its Swap opened the next sheet.
  const closeSheet = () => setSheet((now) => (now?.kind === sheet?.kind ? undefined : now));

  // Each edit sets the card at once: the effect above knows no exercise that is gone.
  function swap(from: string, to: SessionExercise) {
    onEdit(swapIn(session, from, to));
    setCurrent(to.exerciseId);
    // Typed before an earlier swap: it would hide the new target.
    const stale = `${to.exerciseId}:`;
    setDrafts((drafts) => Object.fromEntries(Object.entries(drafts).filter(([key]) => !key.startsWith(stale))));
  }

  function skipExercise(id: string) {
    onEdit(skip(session, id));
    setCurrent(nextOpen(exercises, id));
  }

  // One edit per tap: `onEdit` builds on the rendered session.
  function ban(row: SessionExercise) {
    if (openCount(row)) skipExercise(row.exerciseId);
    onMark(row.exerciseId, { ban: banToday() });
    openSheet("ban", row.exerciseId);
  }

  /** `row`: undefined once swapped out. */
  function restore(id: string, row: SessionExercise | undefined) {
    onMark(id, { ban: null });
    if (row?.skipped) onEdit(addBack(session, id));
    if (row) setCurrent(id);
    restored.current = true;
  }

  // A harder variant is not in the session: its how-to gets no actions.
  const options = sheetRow && swapOptions(docs, session, sheetRow.exerciseId);
  const canSwap = !!options && (options.candidates.length > 0 || !!options.back);
  const sheetBan = sheetRow && exerciseOf(sheetRow.exerciseId).ban;

  function closeBan() {
    const swapNext = !restored.current && sheetRow?.skipped && !loggedCount(sheetRow) && canSwap;
    restored.current = false;
    setSheet(swapNext ? { kind: "swap", exerciseId: sheetRow.exerciseId } : undefined);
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
            const exercise = exerciseOf(id);
            const logged = loggedCount(row);
            const loggedText =
              logged > 0 && `${logged} of ${row.log.length} ${row.log.length === 1 ? "set" : "sets"} logged`;
            if (row.skipped) {
              return (
                <li key={id}>
                  <div className="row-text">
                    <del className="row-name">{exercise.name}</del>
                    <span className="small muted">Skipped{loggedText && `, ${loggedText}`}</span>
                  </div>
                  <div className="row-actions">
                    <button
                      className="btn btn-quiet"
                      aria-label={`Add back ${exercise.name}`}
                      onClick={() => {
                        onEdit(addBack(session, id));
                        setCurrent(id);
                      }}
                    >
                      Add back
                    </button>
                  </div>
                </li>
              );
            }
            const previous = previousLog(docs, id);
            const harder = row.suggestHarder && libraryOf(docs).find((e) => e.id === exercise.harderVariant);
            if (id !== current) {
              return (
                <li key={id}>
                  <button className="row-toggle" aria-expanded={false} onClick={() => setCurrent(id)}>
                    <span className="row-name">{exercise.name}</span>
                    <span className="small muted">{doseText(row, exercise)}</span>
                    {loggedText && <span className="small muted">{loggedText}</span>}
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
                harder={harder || undefined}
                onHowTo={({ id }) => openSheet("how-to", id)}
                draftOf={(index) => drafts[`${id}:${index}`] ?? {}}
                onDraft={(index, draft) => setDrafts((drafts) => ({ ...drafts, [`${id}:${index}`]: draft }))}
                onStopRun={(index) => {
                  if (timer?.kind === "work" && timer.exerciseId === id && timer.index === index) onTimer(undefined);
                }}
                onLog={(log) => onLog(id, log)}
                onStart={
                  timer?.kind === "work"
                    ? undefined
                    : (index, { weightKg, value }) => {
                        const done = drafts[`${id}:${index}`]?.done;
                        const side = !exercise.perSide ? null : done === 1 ? 2 : 1;
                        const run = { exerciseId: id, index, seconds: value, weightKg, side, otherDone: done === 2 } as const;
                        onTimer(startWork(run, Date.now()));
                      }
                }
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
      <div className="session-bar">
        {error && (
          <div className="session-error">
            <SaveError error={error} />
          </div>
        )}
        <TimerBar
          startedAt={session.startedAt}
          minutesLeft={minutesLeft(session, libraryOf(docs))}
          timer={timer}
          now={now}
          // Not under a sheet: screen readers would miss it.
          soundOff={soundOff && !sheet}
          inert={finishing}
          onTimer={onTimer}
          onStop={onStop}
        />
      </div>
      {sheet?.kind === "how-to" && (
        <HowToSheet
          exercise={exerciseOf(sheet.exerciseId)}
          why={whyOf(docs, session.pick.state.cycleId, sheet.exerciseId)}
          besideTitle={sheetRow && <Star exercise={exerciseOf(sheetRow.exerciseId)} onMark={onMark} />}
          choices={
            sheetRow && (
              <Choices
                row={sheetRow}
                canSwap={canSwap}
                onSwap={() => openSheet("swap", sheetRow.exerciseId)}
                onSkip={() => skipExercise(sheetRow.exerciseId)}
              />
            )
          }
          onClose={closeSheet}
        >
          {sheetRow && (
            <CloseButton
              className="btn btn-quiet"
              onPick={() => (sheetBan ? onMark(sheetRow.exerciseId, { ban: null }) : ban(sheetRow))}
            >
              {sheetBan ? "Restore" : "Never again"}
            </CloseButton>
          )}
        </HowToSheet>
      )}
      {sheet?.kind === "ban" && (
        <BanSheet
          exercise={exerciseOf(sheet.exerciseId)}
          onMark={onMark}
          onRestore={() => restore(sheet.exerciseId, sheetRow)}
          onClose={closeBan}
        />
      )}
      {swapRow && options && (
        <SwapSheet
          exercise={exerciseOf(swapRow.exerciseId)}
          candidates={options.candidates.map((row) => ({ row, exercise: exerciseOf(row.exerciseId) }))}
          swappedOut={options.back && exerciseOf(options.back.exerciseId)}
          onSwap={(to) => {
            const { exerciseId } = swapRow;
            swap(exerciseId, to);
            if (!agreesToBan(docs, exerciseOf(exerciseId), session.swaps)) return;
            onMark(exerciseId, { ban: banToday() });
            openSheet("ban", exerciseId);
          }}
          onSwapBack={() => swap(swapRow.exerciseId, options.back!)}
          onClose={closeSheet}
        />
      )}
    </main>
  );
}

type StarProps = { exercise: Exercise; onMark: SessionProps["onMark"] };

export function Star({ exercise: { id, favorite }, onMark }: StarProps) {
  return (
    <button className="star" aria-label="Favorite" aria-pressed={favorite} onClick={() => onMark(id, { favorite: !favorite })}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z" />
      </svg>
    </button>
  );
}

type ChoicesProps = { row: SessionExercise; canSwap: boolean; onSwap: () => void; onSkip: () => void };

function Choices({ row, canSwap, onSwap, onSkip }: ChoicesProps) {
  const noSwap = loggedCount(row) ? "Swap (sets logged)" : canSwap ? undefined : "No swap";
  const canSkip = openCount(row) > 0;
  return (
    <>
      <CloseButton className="btn" disabled={!!noSwap} onPick={onSwap}>
        {noSwap ?? "Swap"}
      </CloseButton>
      <CloseButton className="btn" disabled={!canSkip} onPick={onSkip}>
        {canSkip ? "Skip" : "Skip (all sets logged)"}
      </CloseButton>
    </>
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
  /** Suggested by progression. */
  harder: Exercise | undefined;
  onHowTo: (exercise: Exercise) => void;
  draftOf: (index: number) => Draft;
  onDraft: (index: number, draft: Draft) => void;
  /** Stops the countdown of this set, if one runs. */
  onStopRun: (index: number) => void;
  onLog: (log: SessionExercise["log"]) => void;
  /** Undefined while a countdown runs. */
  onStart: ((index: number, set: LoggedSet) => void) | undefined;
};

function ExerciseCard(props: CardProps) {
  const { nameRef, row, exercise, previous, harder, onHowTo, draftOf, onDraft, onStopRun, onLog, onStart } = props;
  const { log } = row;
  const { measure, perSide } = exercise;
  const cues = exercise.howTo.cues.slice(0, 3).join(", ");
  const weighted = isWeighted(measure);
  const timed = isTimed(measure);
  const sided = perSide && timed;
  const last = log.length - 1;
  const locked = log.length === 1 ? "only one" : log[last] ? "logged" : undefined;
  const rowClass = ["set-row", weighted && (timed ? "set-row-timed-weight" : "set-row-weight"), sided && "set-row-sides"]
    .filter(Boolean)
    .join(" ");
  const textsAt = (index: number) => draftOf(index).texts ?? prefill(row);
  const markInvalid = (index: number) => onDraft(index, { ...draftOf(index), tried: true });
  const next = log.indexOf(null);
  const nextDone = draftOf(next).done;

  function startNext() {
    const { weightKg, value } = parseSet(textsAt(next), measure);
    if (weightKg === undefined || value === undefined) markInvalid(next);
    else onStart!(next, { weightKg, value });
  }

  return (
    <li className="card">
      <div>
        <h3 ref={nameRef} tabIndex={-1}>
          <SheetOpener className="row-toggle how-to-name" onOpen={() => onHowTo(exercise)}>
            {exercise.name}
          </SheetOpener>
        </h3>
        <p className="small muted">{doseText(row, exercise)}</p>
        {harder && (
          <p className="small">
            Ready for a harder variant:{" "}
            <SheetOpener className="row-toggle how-to-name" onOpen={() => onHowTo(harder)}>
              {harder.name}
            </SheetOpener>
          </p>
        )}
        {cues && <p className="cue">{cues}</p>}
      </div>
      <div>
        {perSide && !sided && <p className="small muted sides-hint">One set = left and right. Check after both.</p>}
        <div className={`${rowClass} set-head`}>
          <span>#</span>
          {!(weighted && timed) && <span>Last</span>}
          {weighted && <span>kg</span>}
          <span>{timed ? "Sec" : "Reps"}</span>
          {sided && (
            <>
              <span>L</span>
              <span>R</span>
            </>
          )}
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
                sided={sided}
                done={draftOf(index).done}
                onType={(texts) => onDraft(index, { ...draftOf(index), texts })}
                onInvalid={() => markInvalid(index)}
                onCheck={(set) => {
                  onDraft(index, {});
                  onLog(log.with(index, set));
                }}
                onSide={(done) => {
                  onDraft(index, { ...draftOf(index), done });
                  onStopRun(index);
                }}
                onUncheck={(done) => {
                  onDraft(index, { texts: textsOf(set!), done });
                  onLog(log.with(index, null));
                }}
              />
            );
          })}
        </ol>
      </div>
      {timed && onStart && next >= 0 && (
        <button className="btn" onClick={startNext}>
          Start set {next + 1}
          {nextDone && `, ${nextDone === 1 ? "right" : "left"} side`}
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
  /** Logged. */
  checked: boolean;
  /** Two checks, left and right. */
  sided: boolean;
  done: Side | undefined;
  onType: (texts: SetTexts) => void;
  onInvalid: () => void;
  onCheck: (set: LoggedSet) => void;
  /** `done`: what stays checked in the open set. */
  onSide: (done: Side | undefined) => void;
  onUncheck: (done: Side | undefined) => void;
};

function SetRow(props: SetRowProps) {
  const { className, number, measure, previous, texts, tried, checked, sided, done } = props;
  const { onType, onInvalid, onCheck, onSide, onUncheck } = props;
  const { weightKg, value } = parseSet(texts, measure);
  const unit = isTimed(measure) ? "seconds" : "reps";
  // No room beside two inputs and two checks.
  const lastBelow = isWeighted(measure) && isTimed(measure);
  const errors = [
    weightKg === undefined && "Enter a weight above 0 kg.",
    value === undefined && `Enter whole ${unit} above 0.`,
  ].filter(Boolean);
  const showErrors = tried && errors.length > 0;
  const errorId = `set-${number}-error`;

  function toggle(side?: Side) {
    if (checked) onUncheck(side && (side === 1 ? 2 : 1));
    else if (side && side === done) onSide(undefined);
    else if (weightKg === undefined || value === undefined) onInvalid();
    else if (side && !done) onSide(side);
    else onCheck({ weightKg, value });
  }

  const check = (label: string, side?: Side) => (
    <input
      type="checkbox"
      className="check"
      aria-label={`Set ${number} ${label}`}
      checked={checked || (!!side && side === done)}
      onChange={() => toggle(side)}
    />
  );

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
      {!lastBelow && <span className="small muted">{previous}</span>}
      {isWeighted(measure) && field("weight", "weight in kg", weightKg === undefined)}
      {field("value", unit, value === undefined)}
      {sided ? (
        <>
          {check("left", 1)}
          {check("right", 2)}
        </>
      ) : (
        check("logged")
      )}
      {lastBelow && <span className="small muted set-last">Last {previous}</span>}
      {showErrors && (
        <p id={errorId} role="alert" className="small invalid">
          {errors.join(" ")}
        </p>
      )}
    </li>
  );
}
