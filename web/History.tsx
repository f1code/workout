import { useEffect, useRef, useState } from "react";
import type { Exercise, LoggedSet } from "../core/schema.ts";
import { HowToSheet } from "./HowTo.tsx";
import { BackButton, ExerciseGroups } from "./Setup.tsx";
import {
  finishedSessions,
  libraryOf,
  liveCycle,
  loggedCount,
  loggedSets,
  recordOf,
  type SessionDoc,
  type SessionExercise,
  setsText,
  whyOf,
} from "./session.ts";
import { SheetOpener } from "./Sheet.tsx";
import type { StoredDoc } from "./store.ts";

/** Stored as `history.state`. The ids can be stale: a sync can delete the doc. */
export type Place = { screen: "settings" } | HistoryPlace | ReviewPlace;
type HistoryPlace = { screen: "history"; session?: string; exercise?: string };
export type ReviewPlace = { screen: "review"; exercise?: string };

/** Undefined for the entries of other screens. */
export function placeOf(state: unknown): Place | undefined {
  const { screen, session, exercise } = (state ?? {}) as Record<string, unknown>;
  if (screen === "settings") return { screen };
  if (screen === "review") return typeof exercise === "string" ? { screen, exercise } : { screen };
  if (screen !== "history") return;
  if (typeof session !== "string") return { screen };
  return typeof exercise === "string" ? { screen, session, exercise } : { screen, session };
}

// Built once: the app renders every 250 ms while a timer runs.
const dateFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

type HistoryProps = { docs: StoredDoc[]; place: HistoryPlace; onPlace: (place: Place, replace: boolean) => void };

export function History({ docs, place, onPlace }: HistoryProps) {
  const [howTo, setHowTo] = useState<Exercise>();
  const sessions = finishedSessions(docs);
  const session = sessions.find(({ id }) => id === place.session);
  const exerciseId = session?.body.exercises.find((e) => e.exerciseId === place.exercise)?.exerciseId;
  const library = libraryOf(docs);
  const exerciseOf = (id: string | undefined) => library.find((e) => e.id === id);
  const exercise = exerciseOf(exerciseId);
  const cycle = liveCycle(docs);

  const sessionId = session?.id;
  const last = useRef({ sessionId, exerciseId });
  // The control that held focus may be gone.
  useEffect(() => {
    const left = last.current;
    last.current = { sessionId, exerciseId };
    if (left.sessionId === sessionId && left.exerciseId === exerciseId) return;
    const opener = !sessionId ? left.sessionId! : left.sessionId === sessionId && !exerciseId && pastSetsId(left.exerciseId!);
    const target = opener && document.getElementById(opener);
    (target || document.querySelector<HTMLElement>(".detail h2") || document.querySelector("h1")!).focus();
  }, [sessionId, exerciseId]);

  function pick(id: string) {
    const next: Place = { screen: "history", session: id };
    if (!place.exercise) return onPlace(next, place.session !== undefined);
    // Drops the entry of the past sets, then replaces the detail below it: Back must reach the list.
    addEventListener("popstate", () => onPlace(next, true), { once: true });
    history.back();
  }

  return (
    <main>
      <h1 tabIndex={-1}>History</h1>
      {sessions.length ? (
        <div className={session ? "columns columns-open" : "columns"}>
          <ol className="rows">
            {sessions.map((doc) => (
              <SessionRow key={doc.id} doc={doc} selected={doc === session} onPick={() => pick(doc.id)} />
            ))}
          </ol>
          <div className="detail">
            {!session ? (
              <p className="muted">Select a session.</p>
            ) : exerciseId ? (
              <>
                <h2 tabIndex={-1}>
                  {exercise ? (
                    <SheetOpener className="row-toggle how-to-name" onOpen={() => setHowTo(exercise)}>
                      {exercise.name}
                    </SheetOpener>
                  ) : (
                    exerciseId
                  )}
                </h2>
                <PastSets docs={docs} exerciseId={exerciseId} exercise={exercise} />
              </>
            ) : (
              <>
                <h2 tabIndex={-1}>{dateFormat.format(session.body.startedAt)}</h2>
                <SessionDetail
                  exercises={session.body.exercises}
                  exerciseOf={exerciseOf}
                  onHowTo={setHowTo}
                  onPastSets={(id) => onPlace({ screen: "history", session: session.id, exercise: id }, false)}
                />
              </>
            )}
          </div>
        </div>
      ) : (
        <p>No finished session yet. Start workout on Home begins one.</p>
      )}
      <div className="actions actions-sticky">
        <div className="start-row">
          <BackButton />
        </div>
      </div>
      {howTo && (
        <HowToSheet
          exercise={howTo}
          why={cycle && whyOf(docs, cycle.id, howTo.id)}
          onClose={() => setHowTo(undefined)}
        />
      )}
    </main>
  );
}

const pastSetsId = (exerciseId: string) => `past-sets-${exerciseId}`;

type SessionRowProps = { doc: SessionDoc; selected: boolean; onPick: () => void };

function SessionRow({ doc: { id, body }, selected, onPick }: SessionRowProps) {
  const { startedAt, trainedMinutes, exercises } = body;
  const count = exercises.filter(loggedCount).length;
  return (
    <li>
      <button id={id} className="row-toggle" aria-current={selected || undefined} onClick={onPick}>
        <span className="row-name">{dateFormat.format(startedAt)}</span>
        <span className="small muted">
          {timeFormat.format(startedAt)}, {Math.round(trainedMinutes!)} min, {count}{" "}
          {count === 1 ? "exercise" : "exercises"}
        </span>
      </button>
    </li>
  );
}

type DetailProps = {
  exercises: SessionExercise[];
  exerciseOf: (id: string) => Exercise | undefined;
  onHowTo: (exercise: Exercise) => void;
  onPastSets: (exerciseId: string) => void;
};

function SessionDetail({ exercises, exerciseOf, onHowTo, onPastSets }: DetailProps) {
  return (
    <ExerciseGroups exercises={exercises} heading="h3">
      {(row) => {
        const id = row.exerciseId;
        const exercise = exerciseOf(id);
        const name = exercise?.name ?? id;
        const sets = loggedSets(row);
        const text = (
          <>
            <span className={exercise ? "row-name how-to-name" : "row-name"}>{name}</span>
            {sets.length ? <Sets sets={sets} exercise={exercise} /> : <span className="small muted">Skipped</span>}
          </>
        );
        return (
          <li key={id}>
            {exercise ? (
              <SheetOpener className="row-toggle" onOpen={() => onHowTo(exercise)}>
                {text}
              </SheetOpener>
            ) : (
              <div>{text}</div>
            )}
            <button
              id={pastSetsId(id)}
              className="btn btn-quiet"
              aria-label={`Past sets of ${name}`}
              onClick={() => onPastSets(id)}
            >
              Past sets
            </button>
          </li>
        );
      }}
    </ExerciseGroups>
  );
}

function Sets({ sets, exercise }: { sets: LoggedSet[]; exercise: Exercise | undefined }) {
  const { values, unit } = setsText(sets, exercise);
  return (
    <span className="small">
      {values} {unit && <span className="muted">{unit}</span>}
    </span>
  );
}

type PastSetsProps = { docs: StoredDoc[]; exerciseId: string; exercise: Exercise | undefined };

function PastSets({ docs, exerciseId, exercise }: PastSetsProps) {
  const { exposures, best } = recordOf(docs, exerciseId);
  if (!best) return <p>No sets logged yet.</p>;
  return (
    <>
      <div>
        <h3>Best set</h3>
        <p>
          <Sets sets={[best.set]} exercise={exercise} />
        </p>
        <p className="small muted">{dateFormat.format(best.startedAt)}</p>
      </div>
      <ol className="rows" aria-label="All sets">
        {exposures.map(({ id, startedAt, sets }) => (
          <li key={id}>
            <div>
              <span className="row-name">
                {dateFormat.format(startedAt)}, {timeFormat.format(startedAt)}
              </span>
              <Sets sets={sets} exercise={exercise} />
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}
