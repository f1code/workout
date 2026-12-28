import { type ChangeEvent, type ReactNode, useRef, useState } from "react";
import { ReloadButton } from "./ReloadButton.tsx";
import { BackButton } from "./Setup.tsx";
import { mergeDocs, readAll, type StoredDoc } from "./store.ts";
import { parseBackup, parseText, type Problem, type Problems, toBackup } from "./transfer.ts";

type SettingsProps = {
  db: IDBDatabase;
  onHistory: () => void;
  onReview: () => void;
  onMerged: (docs: StoredDoc[]) => void;
  signOutButton: ReactNode;
};

export function Settings({ db, onHistory, onReview, onMerged, signOutButton }: SettingsProps) {
  return (
    <main>
      <h1 tabIndex={-1}>Settings</h1>
      <div className="actions">
        <button className="btn" onClick={onHistory}>
          View history
        </button>
        <button className="btn" onClick={onReview}>
          Review cycle
        </button>
        <ExportButton db={db} />
        <ImportButton db={db} onMerged={onMerged} />
        {signOutButton}
      </div>
      <div className="actions actions-sticky">
        <div className="start-row">
          <BackButton />
        </div>
      </div>
    </main>
  );
}

type Failure = { title: string; problems: Problem[]; reload?: boolean };

export function useImport() {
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

export function FileButton({ className, onPick, children }: FileButtonProps) {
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

export function Errors({ title, problems, reload }: Failure) {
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
