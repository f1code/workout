import { type ChangeEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { phaseAt } from "../core/picker.ts";
import type { Session } from "../core/schema.ts";
import { explain, signOut } from "./account.ts";
import { banToday } from "./Ban.tsx";
import { CycleReview } from "./CycleReview.tsx";
import { History, type Place, placeOf, timeFormat } from "./History.tsx";
import { ReloadButton } from "./ReloadButton.tsx";
import { SessionScreen } from "./Session.tsx";
import { SaveError, Setup } from "./Setup.tsx";
import {
  finish,
  hasLoggedSets,
  homeStats,
  isResumable,
  isUnfinished,
  libraryOf,
  liveCycle,
  loggedTotal,
  type Mark,
  openCount,
  openTotal,
  PHASE_LABELS,
  positionIn,
  prescriptionDoc,
  type SessionChange,
  skip,
  unfinishedSession,
} from "./session.ts";
import { type Change, type CycleBody, importDocs, mergeDocs, put, readAll, remove, type StoredDoc } from "./store.ts";
import { awaitsFirstPull, passes, sync, type SyncProblem, toPush } from "./sync.ts";
import {
  applyEdit,
  applyStep,
  beepsAt,
  closesAt,
  isSoundOff,
  loadTimer,
  logSets,
  type Run,
  restartSound,
  resumeSound,
  saveTimer,
  signal,
  stepAt,
  stopWork,
  type Timer,
  unlockSound,
} from "./timer.ts";
import { type Parsed, parse, parseBackup, parseText, type Problem, type Problems, toBackup } from "./transfer.ts";

// Built once: Home renders every 250 ms while a timer runs.
const endFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const agoFormat = new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" });

type Screen = "home" | "setup" | "session";

export function App({ db, initialDocs }: { db: IDBDatabase; initialDocs: StoredDoc[] }) {
  const [docs, setDocs] = useState(initialDocs);
  const [saveError, setSaveError] = useState<string>();
  /** `mark`: what failed. Another mark must not clear it. */
  const [markFailure, setMarkFailure] = useState<{ mark: string; message: string }>();
  const markError = markFailure?.message;
  // Also set during a discard. Here, not in the session screen: the user can go back and resume during the save.
  const [finishing, setFinishing] = useState(false);
  const cycle = liveCycle(docs);
  /**
   * Set while History or Cycle review shows, on top of `screen`.
   * Also this history entry's state, so a reload keeps it. Render tests have no `history`.
   */
  const [place, setPlace] = useState(() => (cycle ? placeOf(globalThis.history?.state) : undefined));
  const [screen, setScreen] = useState<Screen>("home");
  const session = unfinishedSession(docs);
  const [timer, setTimer] = useState(() => loadTimer(session?.body));
  const [now, setNow] = useState(Date.now);
  const [soundOff, setSoundOff] = useState(false);
  const checkSound = () => setSoundOff(isSoundOff(Date.now()));
  /** When the app last came to the front. */
  const [shownAt, setShownAt] = useState(now);
  const [syncProblem, setSyncProblem] = useState<SyncProblem>();
  const [syncError, setSyncError] = useState<Error>();
  const run = session && { doc: session, timer };
  /** Resolves to false while the device misses a change: a failed finish leaves it complete. */
  const setsSaved = useRef(Promise.resolve(true));

  useEffect(() => {
    const show = () => {
      if (document.visibilityState !== "visible") return;
      resumeSound(Date.now());
      checkSound();
      setNow(Date.now());
      setShownAt(Date.now());
      void syncNow();
    };
    const unlock = () => {
      unlockSound(Date.now());
      checkSound();
    };
    void syncNow();
    addEventListener("online", syncNow);
    document.addEventListener("visibilitychange", show);
    // Capture: React renders the tap first otherwise, and the notice flashes.
    addEventListener("click", unlock, true);
    return () => {
      removeEventListener("online", syncNow);
      document.removeEventListener("visibilitychange", show);
      removeEventListener("click", unlock, true);
    };
  }, []);

  const ticking = !!session && (!!timer || screen === "session");
  useEffect(() => {
    if (!ticking) return;
    const interval = setInterval(() => {
      setNow(Date.now());
      restartSound(Date.now());
      checkSound();
    }, 250);
    return () => clearInterval(interval);
  }, [ticking]);

  const lastTick = useRef(now);
  // Not in the interval: its closure would drop sets checked since it started.
  useEffect(() => {
    const last = lastTick.current;
    lastTick.current = now;
    if (!timer || finishing) return;
    const beeps = beepsAt(timer, last, now);
    if (beeps) signal(beeps, now);
    const step = stepAt(timer, now);
    if (step) update(applyStep(run!, step));
  }, [now, timer, finishing]);

  // Not on every tick: a failed save would retry without end.
  useEffect(() => {
    if (!run || finishing) return;
    const finishedAt = closesAt(run, shownAt);
    if (finishedAt !== undefined) void finishSession(finishedAt);
  }, [shownAt, timer]);

  const lastPlace = useRef(place);
  lastPlace.current = place;
  useEffect(() => {
    const leave = ({ state }: PopStateEvent) => {
      const sheet = document.querySelector<HTMLDialogElement>("dialog[open]");
      if (sheet) {
        sheet.close();
        // Back used up this screen's entry.
        history.pushState(lastPlace.current ?? null, "");
        return;
      }
      setNow(Date.now());
      setPlace(placeOf(state));
      setScreen("home");
    };
    addEventListener("popstate", leave);
    return () => removeEventListener("popstate", leave);
  }, []);

  // Outdated: the cycle may be among the docs this version cannot read.
  const pulling = awaitsFirstPull() || syncProblem === "outdated";
  // The cycle id: a pull can bring a newer cycle, and an open setup's pick comes from the old one.
  const opened = place ? place.screen : screen === "setup" ? `setup ${cycle?.id}` : screen;
  const shown = cycle ? opened : pulling ? "first pull" : "no cycle";
  const lastShown = useRef(shown);
  // The control that held focus is gone.
  useEffect(() => {
    if (shown === lastShown.current) return;
    lastShown.current = shown;
    scrollTo(0, 0);
    document.querySelector("h1")!.focus();
  }, [shown]);

  function open(screen: Screen) {
    history.pushState(null, "");
    if (screen === "setup") {
      setSaveError(undefined);
      setMarkFailure(undefined);
    }
    setNow(Date.now());
    setScreen(screen);
  }

  function changePlace(next: Place, replace: boolean) {
    if (replace) history.replaceState(next, "");
    else history.pushState(next, "");
    setPlace(next);
  }

  const store = (saved: StoredDoc) => setDocs((docs) => [...docs.filter(({ id }) => id !== saved.id), saved]);

  // At once: sign out checks after the sync whether its screen is still open.
  const refresh = (stored: StoredDoc[]) => flushSync(() => setDocs((docs) => refreshed(docs, stored)));

  /** Never rejects. */
  async function syncNow() {
    try {
      const problem = await sync(db, refresh);
      flushSync(() => {
        setSyncProblem(problem);
        setSyncError(undefined);
      });
    } catch (error) {
      setSyncError(error as Error);
    }
  }

  async function start({ id, body }: SessionChange) {
    // A second failure must show, and be announced, again.
    setSaveError(undefined);
    const saved = await save(id, body);
    if (!saved) return;
    setsSaved.current = Promise.resolve(true);
    store(saved);
    // The session takes over setup's history entry. The user may have gone back during the save.
    setScreen((screen) => (screen === "setup" ? "session" : screen));
  }

  async function save(id: string, body: Session, updatedAt?: number) {
    try {
      const saved = await put(db, { id, kind: "session", body }, updatedAt);
      setSaveError(undefined);
      return saved;
    } catch (error) {
      setSaveError((error as Error).message);
    }
  }

  async function saveMark(mark: string, change: Change) {
    // A second failure must show, and be announced, again.
    setMarkFailure((failure) => (failure?.mark === mark ? undefined : failure));
    try {
      store(await put(db, change));
    } catch (error) {
      setMarkFailure({ mark, message: (error as Error).message });
    }
  }

  function markExercise(exerciseId: string, mark: Mark) {
    const exercise = libraryOf(docs).find((e) => e.id === exerciseId)!;
    const body = { ...exercise, ...mark };
    void saveMark(`${exerciseId} ${Object.keys(mark)}`, { id: `exercise:${exerciseId}`, kind: "exercise", body });
  }

  function markPrescription(exerciseId: string, anchor: boolean) {
    const { id, body } = prescriptionDoc(docs, cycle!.id, exerciseId)!;
    void saveMark(`${exerciseId} anchor`, { id, kind: "prescription", body: { ...body, anchor, anchorByUser: true } });
  }

  /** From Cycle review: a session the user can resume must not go on with the exercise. */
  function banExercise(exerciseId: string) {
    const row = session?.body.exercises.find((e) => e.exerciseId === exerciseId);
    // Any edit would make a session past its time limit resumable again.
    if (run && row && openCount(row) && isResumable(run.doc, !!timer, Date.now())) {
      update(applyEdit(run, skip(run.doc.body, exerciseId), Date.now()));
    }
    markExercise(exerciseId, { ban: banToday() });
  }

  function changeTimer(next: Timer | undefined) {
    const { body } = session!;
    setTimer(next);
    setNow(Date.now());
    // After the session: a reload must not find the rest without its set.
    void setsSaved.current.then((saved) => saved && saveTimer(body, next));
  }

  function update({ doc, timer: next }: Run) {
    // A save after the finish would reopen the session.
    if (finishing) return;
    if (doc !== session) {
      // Before the save: the next tap builds on this body.
      store(doc);
      setsSaved.current = save(doc.id, doc.body, doc.updatedAt).then(Boolean);
    }
    changeTimer(next);
  }

  async function finishSession(finishedAt: number) {
    const { id, body } = session!;
    const finished = finish(body, libraryOf(docs), finishedAt);
    setFinishing(true);
    const saved = await save(id, finished);
    setFinishing(false);
    if (!saved) return;
    store(saved);
    void syncNow();
    changeTimer(undefined);
    // The user may have gone back during the save.
    if (lastShown.current === "session") history.back();
  }

  async function discardSession() {
    if (finishing) return;
    const { id, body } = session!;
    const logged = loggedTotal(body);
    const loss = logged ? `${logged} logged ${logged === 1 ? "set" : "sets"} will not count.` : "No sets logged.";
    if (!confirm(`Discard session? ${loss}`)) return;
    // A second failure must show, and be announced, again.
    setSaveError(undefined);
    setFinishing(true);
    try {
      await remove(db, id);
    } catch (error) {
      setSaveError((error as Error).message);
      return;
    } finally {
      setFinishing(false);
    }
    setDocs((docs) => docs.filter((doc) => doc.id !== id));
    changeTimer(undefined);
    // The button that held focus is gone.
    document.querySelector("h1")!.focus();
    // The user may have resumed during the delete.
    if (lastShown.current === "session") history.back();
  }

  const signOutButton = <SignOutButton db={db} onSync={syncNow} />;
  if (shown === "first pull") {
    const retry = () => {
      // The button that held focus goes away.
      document.querySelector("h1")!.focus();
      // A second failure must be announced again.
      setSyncError(undefined);
      void syncNow();
    };
    return (
      <FirstPull problem={syncProblem} error={syncError} onRetry={retry}>
        {signOutButton}
      </FirstPull>
    );
  }
  if (!cycle) {
    const onImported = (docs: StoredDoc[]) => {
      setDocs(docs);
      void syncNow();
    };
    return (
      <NoCycle db={db} onImported={onImported} signOutButton={signOutButton}>
        <SyncNotice problem={syncProblem} error={syncError} />
      </NoCycle>
    );
  }
  const error = saveError ?? markError;
  if (place?.screen === "review") {
    return (
      <CycleReview
        docs={docs}
        cycle={cycle}
        place={place}
        error={error}
        onPlace={changePlace}
        onMark={markExercise}
        onBan={banExercise}
        onAnchor={markPrescription}
      />
    );
  }
  if (place) return <History docs={docs} place={place} onPlace={changePlace} />;
  if (screen === "setup") {
    const errors = { saveError, markError };
    return <Setup key={shown} docs={docs} cycle={cycle} {...errors} onMark={markExercise} onStart={start} />;
  }
  if (screen === "session" && run) {
    return (
      <SessionScreen
        docs={docs}
        session={run.doc.body}
        updatedAt={run.doc.updatedAt}
        timer={timer}
        now={now}
        soundOff={soundOff}
        saveError={saveError}
        markError={markError}
        finishing={finishing}
        onLog={(...change) => update(logSets(run, ...change, Date.now()))}
        onEdit={(body) => update(applyEdit(run, body, Date.now()))}
        onMark={markExercise}
        onTimer={changeTimer}
        onStop={() => timer?.kind === "work" && update(applyStep(run, stopWork(timer, Date.now())))}
        onFinish={() => finishSession(Date.now())}
      />
    );
  }
  const onMerged = (docs: StoredDoc[]) => {
    refresh(docs);
    void syncNow();
  };
  const resumable = run && isResumable(run.doc, !!timer, now);
  return (
    <Home
      db={db}
      cycle={cycle.body}
      position={positionIn(docs, cycle.id)}
      stats={homeStats(docs, cycle, now)}
      onMerged={onMerged}
      signOutButton={signOutButton}
    >
      <SyncNotice problem={syncProblem} error={syncError} />
      {error && <SaveError error={error} />}
      {resumable && <ResumeBanner session={run.doc.body} />}
      <button className="btn btn-primary" onClick={() => open(resumable ? "session" : "setup")}>
        {resumable ? "Resume workout" : "Start workout"}
      </button>
      {resumable && (
        <button className="btn btn-quiet" onClick={discardSession}>
          Discard session
        </button>
      )}
      <button className="btn" onClick={() => changePlace({ screen: "history" }, false)}>
        View history
      </button>
      <button
        className="btn"
        onClick={() => {
          setMarkFailure(undefined);
          changePlace({ screen: "review" }, false);
        }}
      >
        Review cycle
      </button>
    </Home>
  );
}

/**
 * Keeps the running session from memory: the database may miss its last logged set.
 * Leaves out one another tab started: it would take over this tab's screen and timer.
 */
function refreshed(docs: StoredDoc[], stored: StoredDoc[]): StoredDoc[] {
  const running = unfinishedSession(docs);
  return running ? [...stored.filter((doc) => doc.id !== running.id && !isUnfinished(doc)), running] : stored;
}

const SYNC_PROBLEMS: Record<SyncProblem, string> = {
  "signed-out": "Your sign-in session has ended, so changes stay on this device. Reload to sign in.",
  outdated: "This version of the app cannot read some of your data. Close every Workout window, then open the app again.",
  refused: "The server refused changes from this device, so they stay here only. Export data to keep a copy.",
};

type SyncState = { problem: SyncProblem | undefined; error: Error | undefined };

/** Shows only what waiting does not fix. */
function SyncNotice({ problem, error }: SyncState) {
  if (!problem && (!error || passes(error))) return null;
  return (
    <>
      <p role="alert">{problem ? SYNC_PROBLEMS[problem] : `Could not sync. Reload and try again. (${error!.message})`}</p>
      {(!problem || problem === "signed-out") && <ReloadButton />}
    </>
  );
}

function FirstPull({ problem, error, onRetry, children }: SyncState & { onRetry: () => void; children: ReactNode }) {
  // `explain` reads every TypeError as a lost connection.
  const failure = problem
    ? SYNC_PROBLEMS[problem]
    : error && explain(passes(error) ? error : new Error(error.message), "get your data");
  return (
    <main>
      <h1 tabIndex={-1}>Getting your data</h1>
      {failure ? <p role="alert">{failure}</p> : <p>Your cycle and sessions load from the server.</p>}
      <div className="actions">
        {problem === "signed-out" && <ReloadButton />}
        {!problem && error && (
          <button className="btn btn-primary" onClick={onRetry}>
            Try again
          </button>
        )}
        {children}
      </div>
    </main>
  );
}

function ResumeBanner({ session }: { session: Session }) {
  const logged = loggedTotal(session);
  const sets = logged + openTotal(session);
  const started = timeFormat.format(session.startedAt);
  return (
    <div>
      <p className="row-name">Session in progress</p>
      <p className="small muted">
        {logged} of {sets} {sets === 1 ? "set" : "sets"} logged, started {started}
      </p>
    </div>
  );
}

type HomeStats = ReturnType<typeof homeStats>;

type HomeProps = {
  db: IDBDatabase;
  cycle: CycleBody;
  position: number;
  stats: HomeStats;
  onMerged: (docs: StoredDoc[]) => void;
  signOutButton: ReactNode;
  children: ReactNode;
};

function Home({ db, cycle, position, stats, onMerged, signOutButton, children }: HomeProps) {
  return (
    <main>
      <h1 tabIndex={-1}>{cycle.goal}</h1>
      <Position cycle={cycle} position={position} />
      <Stats stats={stats} minutesPerWeek={cycle.minutesPerWeek} />
      <div className="actions">
        {children}
        <ExportButton db={db} />
        <ImportButton db={db} onMerged={onMerged} />
        {signOutButton}
      </div>
    </main>
  );
}

export function Position({ cycle, position }: { cycle: CycleBody; position: number }) {
  const { phases, totalMinutes } = cycle;
  const current = phaseAt(cycle, position).name;
  const [now, total] = [formatMinutes(position), formatMinutes(totalMinutes)];
  return (
    <div>
      <p className="position-now">
        <span className="num">{now}</span> <span className="muted">of {total}</span>
      </p>
      <div
        className="position-track"
        role="progressbar"
        aria-label="Cycle position"
        aria-valuemin={0}
        aria-valuemax={totalMinutes}
        aria-valuenow={Math.min(Math.floor(position), totalMinutes)}
        aria-valuetext={`${now} of ${total}, ${PHASE_LABELS[current]}`}
      >
        {phases.map(({ name }, i) => {
          const filled = Math.min(Math.max((position * phases.length) / totalMinutes - i, 0), 1);
          return (
            <span key={name}>
              <i style={{ width: `${filled * 100}%` }} />
            </span>
          );
        })}
      </div>
      <ol className="position-phases">
        {phases.map(({ name }) => (
          <li key={name} aria-current={name === current ? "step" : undefined}>
            {PHASE_LABELS[name]}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Stats({ stats, minutesPerWeek }: { stats: HomeStats; minutesPerWeek: number }) {
  const { weekMinutes, daysSinceLast } = stats;
  return (
    <div className="stats">
      <p>
        {weekMinutes} of {minutesPerWeek} min, last 7 days
      </p>
      <p>{endText(stats)}</p>
      {daysSinceLast !== undefined && <p>Last session: {agoFormat.format(-daysSinceLast, "day")}</p>}
    </div>
  );
}

function endText({ complete, endsAt, daysSinceLast }: HomeStats): string {
  if (complete) return "Cycle complete. Time for a new goal. Until then, sessions continue the Peak phase.";
  if (endsAt !== undefined) return `At your pace the cycle ends about ${endFormat.format(endsAt)}`;
  if (daysSinceLast === undefined) return "The end date shows after your first session";
  return "No end date: no trained minutes in the last 28 days";
}

function formatMinutes(minutes: number): string {
  const rest = Math.floor(minutes % 60);
  return `${Math.floor(minutes / 60)} h${rest ? ` ${String(rest).padStart(2, "0")}` : ""}`;
}

type Failure = { title: string; problems: Problem[]; reload?: boolean };

function useImport() {
  const [failure, setFailure] = useState<Failure>();

  /** `run` resolves to the problems that kept it from importing. */
  async function load(source: string, run: () => Promise<Problems | undefined>) {
    setFailure(undefined);
    try {
      const problems = (await run())?.problems;
      if (problems) setFailure({ title: `${source} has ${problems.length} ${problems.length === 1 ? "problem" : "problems"}`, problems });
    } catch (error) {
      const message = `Reload the app. (${(error as Error).message})`;
      setFailure({ title: `Could not import ${source}`, problems: [{ path: "", message }], reload: true });
    }
  }
  return { failure, load };
}

type FileButtonProps = { className: string; onPick: (file: File) => void; children: ReactNode };

function FileButton({ className, onPick, children }: FileButtonProps) {
  const fileInput = useRef<HTMLInputElement>(null);

  function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Without this, picking the corrected file again fires no change event.
    event.target.value = "";
    if (file) onPick(file);
  }
  return (
    <>
      <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={pickFile} />
      <button className={`btn ${className}`} onClick={() => fileInput.current!.click()}>
        {children}
      </button>
    </>
  );
}

function ImportButton({ db, onMerged }: { db: IDBDatabase; onMerged: (docs: StoredDoc[]) => void }) {
  const { failure, load } = useImport();
  const [done, setDone] = useState("");

  const merge = (file: File) => {
    // A second import must be announced again.
    setDone("");
    return load(file.name, async () => {
      const parsed = parseText(await file.text(), parseBackup);
      if ("problems" in parsed) return parsed;
      const merged = await mergeDocs(db, parsed.docs);
      if (!merged) {
        const message = "Its active cycle is not the one in this app. Export data from this app and start from that file.";
        return { problems: [{ path: "", message }] };
      }
      onMerged(merged.docs);
      setDone(merged.saved ? `Imported ${file.name}` : `Nothing new in ${file.name}`);
    });
  };
  return (
    <>
      {failure && <Errors {...failure} />}
      {/* One grid item: the empty status takes no gap. */}
      <div className="with-status">
        <FileButton className="btn-quiet" onPick={merge}>
          Import backup
        </FileButton>
        {/* Always there: screen readers announce only a change inside it. */}
        <p role="status">{done}</p>
      </div>
    </>
  );
}

type NoCycleProps = {
  db: IDBDatabase;
  onImported: (docs: StoredDoc[]) => void;
  signOutButton: ReactNode;
  children: ReactNode;
};

function NoCycle({ db, onImported, signOutButton, children }: NoCycleProps) {
  const { failure, load } = useImport();

  const importFrom = (source: string, read: () => Parsed | Promise<Parsed>) =>
    load(source, async () => {
      const parsed = await read();
      if ("problems" in parsed) return parsed;
      onImported(await importDocs(db, parsed.docs));
      void navigator.storage?.persist();
    });

  return (
    <main>
      <h1 tabIndex={-1}>No cycle yet</h1>
      {!failure && <p>Import a cycle file or a backup, or load the example cycle.</p>}
      {failure && <Errors {...failure} />}
      <div className="actions">
        {children}
        <FileButton
          className="btn-primary"
          onPick={(file) => importFrom(file.name, async () => parseText(await file.text(), parse))}
        >
          Import a file
        </FileButton>
        <button className="btn" onClick={() => importFrom("the example cycle", () => parse(windsurfCamp))}>
          Load the example cycle
        </button>
        {signOutButton}
      </div>
    </main>
  );
}

function Errors({ title, problems, reload }: Failure) {
  return (
    <div className="errors" role="alert">
      <h2>{title}</h2>
      <p className="small">Nothing was imported.</p>
      <ul>
        {problems.map(({ path, message }, i) => (
          <li key={i}>
            {path && <code>{path}</code>}
            {message}
          </li>
        ))}
      </ul>
      {reload && <ReloadButton />}
    </div>
  );
}

function ExportButton({ db }: { db: IDBDatabase }) {
  const [error, setError] = useState<string>();

  async function download() {
    setError(undefined);
    let backup: string;
    try {
      backup = toBackup(await readAll(db));
    } catch (error) {
      setError((error as Error).message);
      return;
    }
    const url = URL.createObjectURL(new Blob([backup], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `workout-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    // Safari still reads the URL after click() returns.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  return (
    <>
      <button className="btn btn-quiet" onClick={download}>
        Export data
      </button>
      {error && (
        <>
          <p role="alert">Could not export. Reload and try again. ({error})</p>
          <ReloadButton />
        </>
      )}
    </>
  );
}

/** What a sign-out deletes for good. */
function lossOf(docs: StoredDoc[]): string {
  const unsent = toPush(docs).length;
  const session = unfinishedSession(docs);
  const changes = unsent
    ? ` ${unsent} ${unsent === 1 ? "change is" : "changes are"} not on the server and will be lost.`
    : "";
  return session && hasLoggedSets(session.body) ? `${changes} The session in progress will be lost.` : changes;
}

function SignOutButton({ db, onSync }: { db: IDBDatabase; onSync: () => Promise<void> }) {
  const button = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);

  async function confirmAndSignOut() {
    if (busy) return;
    setError(undefined);
    setBusy(true);
    try {
      await onSync();
      const loss = lossOf(await readAll(db));
      // The user may have left the screen during the sync.
      if (!button.current) return;
      if (!confirm(`Sign out? This deletes all workout data on this device.${loss}`)) return setBusy(false);
      await signOut(db);
      // Drops what the app holds in memory; without a stored user it opens on sign-in.
      location.reload();
    } catch (error) {
      setError(error as Error);
      setBusy(false);
    }
  }
  return (
    <>
      <button ref={button} className="btn btn-quiet" aria-disabled={busy} onClick={confirmAndSignOut}>
        {busy ? "Sign out (please wait)" : "Sign out"}
      </button>
      {/* fetch rejects with a TypeError when the server is out of reach. */}
      {error instanceof TypeError ? (
        <p role="alert">No connection. Nothing was deleted. Connect to the internet and try again.</p>
      ) : (
        error && (
          <>
            <p role="alert">Could not sign out. Reload and try again. ({error.message})</p>
            <ReloadButton />
          </>
        )
      )}
    </>
  );
}
