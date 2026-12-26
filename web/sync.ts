import { z } from "zod";
import { storedUser } from "./account.ts";
import { isUnfinished } from "./session.ts";
import { committed, Doc, readAll, result, type StoredDoc } from "./store.ts";

const TIMEOUT_MS = 30_000;
/** Half of what the server takes. */
const MAX_BATCH = 500_000;
const CURSOR = "cursor";

const Pulled = z.object({ docs: z.array(z.unknown()), cursor: z.int().nonnegative() });

/** What waiting does not fix. `outdated`: the server holds docs this version of the app cannot read. */
export type SyncProblem = "signed-out" | "outdated" | "refused";

/** True until a first pull has stored all docs: the server may hold a cycle, and an import would beat it. */
export const awaitsFirstPull = () => storedUser() !== null && localStorage.getItem(CURSOR) === null;

/** Leaves out running sessions: they stay on their device (PRD S6). */
export const toPush = (docs: StoredDoc[]) => docs.filter((doc) => doc.unsent && !isUnfinished(doc));

/** Offline, a timeout or a server failure. */
export const passes = (error: Error & { passes?: boolean }) => !!error.passes;

const unexpected = (status: number) =>
  Object.assign(new Error(`server answered ${status}`), { passes: status >= 500 });

let last: Promise<unknown> = Promise.resolve();

/**
 * Pulls, hands all docs to `onPulled`, then pushes. Runs one at a time.
 * Rejects on any other failure; `passes` tells those that end by themselves.
 */
export function sync(db: IDBDatabase, onPulled: (docs: StoredDoc[]) => void): Promise<SyncProblem | undefined> {
  const run = () => syncOnce(db, onPulled);
  const next = last.then(run, run);
  last = next;
  return next;
}

async function syncOnce(db: IDBDatabase, onPulled: (docs: StoredDoc[]) => void): Promise<SyncProblem | undefined> {
  const user = storedUser();
  if (!user) return;
  const pullProblem = await pull(db, user);
  if (pullProblem === "signed-out") return pullProblem;
  onPulled(await readAll(db));
  const pushProblem = await push(db, user);
  return pushProblem === "signed-out" ? pushProblem : (pullProblem ?? pushProblem);
}

async function pull(db: IDBDatabase, user: string): Promise<SyncProblem | undefined> {
  const { status, text } = await request(user, `?cursor=${localStorage.getItem(CURSOR) ?? 0}`);
  if (status === 401) return "signed-out";
  if (status !== 200) throw unexpected(status);
  const { docs, cursor } = Pulled.parse(JSON.parse(text));
  const readable = docs.flatMap((doc) => Doc.safeParse(doc).data ?? []);
  // Equal times: the server's copy wins, because the server skips an equal push.
  await change(db, user, readable, (doc, local) => (!local || doc.updatedAt >= local.updatedAt ? doc : undefined));
  // The cursor stays: a later version of the app must get these docs again.
  if (readable.length < docs.length) return "outdated";
  if (storedUser() === user) localStorage.setItem(CURSOR, String(cursor));
}

async function push(db: IDBDatabase, user: string): Promise<SyncProblem | undefined> {
  const docs = await readAll(db);
  checkUser(user);
  let problem: SyncProblem | undefined;
  for (const batch of batches(toPush(docs))) {
    const { status } = await request(user, "", { method: "POST", body: JSON.stringify({ docs: batch }) });
    if (status === 401) return "signed-out";
    if (status === 400 || status === 413) {
      problem = "refused";
      continue;
    }
    if (status !== 204) throw unexpected(status);
    // An edit made during the push stays unsent.
    await change(db, user, batch, (doc, local) => (local?.updatedAt === doc.updatedAt ? local : undefined));
  }
  return problem;
}

async function request(user: string, query: string, init?: RequestInit) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const res = await fetch(`/api/docs${query}`, { ...init, headers: { "X-User": user }, signal });
    // Inside the try: the connection can drop during the body.
    return { status: res.status, text: await res.text() };
  } catch (error) {
    throw Object.assign(error as Error, { passes: true });
  }
}

function batches(docs: StoredDoc[]): StoredDoc[][] {
  const batches: StoredDoc[][] = [];
  let size = Infinity;
  for (const doc of docs) {
    const bytes = new Blob([JSON.stringify(doc)]).size + 1;
    size += bytes;
    if (size > MAX_BATCH) {
      batches.push([]);
      size = bytes;
    }
    batches.at(-1)!.push(doc);
  }
  return batches;
}

/** Stores what `pick` returns, as sent, in one transaction. */
async function change(
  db: IDBDatabase,
  user: string,
  docs: Doc[],
  pick: (doc: Doc, local: StoredDoc | undefined) => Doc | undefined,
): Promise<void> {
  const tx = db.transaction("docs", "readwrite");
  const store = tx.objectStore("docs");
  const stored: StoredDoc[] = await result(store.getAll());
  // After the read: an erase that began earlier has cleared the user by now, a later one clears these docs.
  checkUser(user);
  const locals = new Map(stored.map((doc) => [doc.id, doc]));
  for (const doc of docs) {
    const picked = pick(doc, locals.get(doc.id));
    if (picked) store.put({ ...picked, unsent: false });
  }
  await committed(tx);
}

/** Another tab may have signed out, or signed in another user, during a request. */
function checkUser(user: string) {
  if (storedUser() !== user) throw new Error("the user changed during the sync");
}
