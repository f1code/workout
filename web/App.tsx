import { type ChangeEvent, type ReactNode, useEffect, useRef, useState } from "react";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { phaseAt } from "../core/picker.ts";
import type { Session } from "../core/schema.ts";
import { ReloadButton } from "./ReloadButton.tsx";
import { SessionScreen } from "./Session.tsx";
import { SaveError, Setup } from "./Setup.tsx";
import { finish, hasLoggedSets, libraryOf, liveCycle, positionIn, type SessionDoc, unfinishedSession } from "./session.ts";
import { type Change, type CycleBody, importDocs, put, readAll, type StoredDoc } from "./store.ts";
import { type Parsed, parse, parseText, type Problem, toBackup } from "./transfer.ts";

const PHASE_LABELS = { base: "Base", build: "Build", peak: "Peak" };

type Screen = "home" | "setup" | "session";

export function App({ db, initialDocs }: { db: IDBDatabase; initialDocs: StoredDoc[] }) {
  const [docs, setDocs] = useState(initialDocs);
  const [screen, setScreen] = useState<Screen>("home");
  const [saveError, setSaveError] = useState<string>();
  // Here, not in the session screen: the user can go back and resume during the save.
  const [finishing, setFinishing] = useState(false);
  const cycle = liveCycle(docs);
  const session = unfinishedSession(docs);

  useEffect(() => {
    const goHome = () => {
      const sheet = document.querySelector<HTMLDialogElement>("dialog[open]");
      if (!sheet) return setScreen("home");
      sheet.close();
      // Back used up this screen's entry.
      history.pushState(null, "");
    };
    addEventListener("popstate", goHome);
    return () => removeEventListener("popstate", goHome);
  }, []);

  const shown = cycle ? screen : "no cycle";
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
    setScreen(screen);
  }

  const store = (saved: StoredDoc) => setDocs((docs) => [...docs.filter(({ id }) => id !== saved.id), saved]);

  async function start(change: Change) {
    const saved = await put(db, change);
    store(saved);
    setSaveError(undefined);
    // The session takes over setup's history entry. The user may have gone back during the save.
    setScreen((screen) => (screen === "setup" ? "session" : screen));
  }

  async function save(id: string, body: Session) {
    try {
      const saved = await put(db, { id, kind: "session", body });
      setSaveError(undefined);
      return saved;
    } catch (error) {
      setSaveError((error as Error).message);
    }
  }

  function edit(doc: SessionDoc, body: Session) {
    // Before the save: the next tap builds on this body.
    store({ ...doc, body });
    void save(doc.id, body);
  }

  async function finishSession({ id, body }: SessionDoc) {
    const finished = finish(body, libraryOf(docs), Date.now());
    setFinishing(true);
    const saved = await save(id, finished);
    setFinishing(false);
    if (!saved) return;
    store(saved);
    // The user may have gone back during the save.
    if (lastShown.current === "session") history.back();
  }

  if (!cycle) return <NoCycle db={db} onImported={setDocs} />;
  if (screen === "setup") return <Setup docs={docs} cycle={cycle} onStart={start} />;
  if (screen === "session" && session) {
    return (
      <SessionScreen
        docs={docs}
        session={session.body}
        saveError={saveError}
        finishing={finishing}
        onEdit={(body) => edit(session, body)}
        onFinish={() => finishSession(session)}
      />
    );
  }
  const resumable = session && hasLoggedSets(session.body);
  return (
    <Home db={db} cycle={cycle.body} position={positionIn(docs, cycle.id)}>
      {saveError && <SaveError error={saveError} />}
      <button className="btn btn-primary" onClick={() => open(resumable ? "session" : "setup")}>
        {resumable ? "Resume workout" : "Start workout"}
      </button>
    </Home>
  );
}

type HomeProps = { db: IDBDatabase; cycle: CycleBody; position: number; children: ReactNode };

/** `children`: save error and primary button. */
function Home({ db, cycle, position, children }: HomeProps) {
  return (
    <main>
      <h1 tabIndex={-1}>{cycle.goal}</h1>
      <Position cycle={cycle} position={position} />
      <div className="actions">
        {children}
        <ExportButton db={db} />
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

function formatMinutes(minutes: number): string {
  const rest = Math.floor(minutes % 60);
  return `${Math.floor(minutes / 60)} h${rest ? ` ${String(rest).padStart(2, "0")}` : ""}`;
}

type Failure = { title: string; problems: Problem[]; reload?: boolean };
type NoCycleProps = { db: IDBDatabase; onImported: (docs: StoredDoc[]) => void };

function NoCycle({ db, onImported }: NoCycleProps) {
  const [failure, setFailure] = useState<Failure>();
  const fileInput = useRef<HTMLInputElement>(null);

  async function load(source: string, read: () => Parsed | Promise<Parsed>) {
    setFailure(undefined);
    try {
      const parsed = await read();
      if ("problems" in parsed) {
        const { problems } = parsed;
        setFailure({ title: `${source} has ${problems.length} ${problems.length === 1 ? "problem" : "problems"}`, problems });
        return;
      }
      onImported(await importDocs(db, parsed.docs));
      void navigator.storage?.persist();
    } catch (error) {
      const message = `Reload the app. (${(error as Error).message})`;
      setFailure({ title: `Could not import ${source}`, problems: [{ path: "", message }], reload: true });
    }
  }

  function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Without this, picking the corrected file again fires no change event.
    event.target.value = "";
    if (file) void load(file.name, async () => parseText(await file.text()));
  }

  return (
    <main>
      <h1>No cycle yet</h1>
      {!failure && <p>Import a cycle file or a backup, or load the example cycle.</p>}
      {failure && <Errors {...failure} />}
      <div className="actions">
        <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={pickFile} />
        <button className="btn btn-primary" onClick={() => fileInput.current!.click()}>
          Import a file
        </button>
        <button className="btn" onClick={() => load("the example cycle", () => parse(windsurfCamp))}>
          Load the example cycle
        </button>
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
