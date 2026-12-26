import { z } from "zod";
import { Cycle, Exercise, Prescription, Profile, Session } from "../core/schema.ts";

const CycleBody = z
  .strictObject(Cycle.shape)
  .omit({ prescriptions: true })
  .superRefine((body, ctx) => {
    for (const issue of Cycle.safeParse({ ...body, prescriptions: [] }).error?.issues ?? []) {
      ctx.addIssue({ ...issue });
    }
  });
export type CycleBody = z.infer<typeof CycleBody>;

const envelope = { id: z.string(), updatedAt: z.int().nonnegative(), deleted: z.boolean() };

const DocShape = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ ...envelope, kind: z.literal("profile"), body: Profile }),
    z.strictObject({ ...envelope, kind: z.literal("exercise"), body: Exercise }),
    z.strictObject({ ...envelope, kind: z.literal("cycle"), body: CycleBody }),
    z.strictObject({ ...envelope, kind: z.literal("prescription"), body: Prescription }),
    z.strictObject({ ...envelope, kind: z.literal("session"), body: Session }),
  ],
  "unknown doc kind",
);
/** `updatedAt`: epoch milliseconds. */
export type Doc = z.infer<typeof DocShape>;
export const Doc = DocShape.refine(idMatches, { path: ["id"], error: "id does not match kind and body" });

type Unstamped<D> = D extends Doc ? Omit<D, "updatedAt" | "deleted"> : never;
export type Change = Unstamped<Doc>;
/** `unsent`: holds changes the server has not received. */
export type StoredDoc = Doc & { unsent: boolean };

const UUID = z.uuid();

function idMatches(doc: Change): boolean {
  const [kind, first, ...rest] = doc.id.split(":");
  if (kind !== doc.kind) return false;
  switch (doc.kind) {
    case "profile":
      return doc.id === "profile";
    case "exercise":
      return doc.id === `exercise:${doc.body.id}`;
    case "cycle":
    case "session":
      return UUID.safeParse(first).success && !rest.length;
    case "prescription":
      return UUID.safeParse(first).success && rest.join(":") === doc.body.exerciseId;
  }
}

export function openDb(): Promise<IDBDatabase> {
  const open = indexedDB.open("workout", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("docs", { keyPath: "id" });
  return result(open);
}

/** Includes deleted docs. */
export function readAll(db: IDBDatabase): Promise<StoredDoc[]> {
  return result(db.transaction("docs").objectStore("docs").getAll());
}

export async function put(db: IDBDatabase, change: Change, updatedAt?: number): Promise<StoredDoc> {
  const tx = db.transaction("docs", "readwrite");
  const replaced: StoredDoc | undefined = await result(tx.objectStore("docs").get(change.id));
  const stored = write(tx, { ...change, updatedAt: updatedAt ?? stamp(replaced), deleted: false } as Doc);
  await committed(tx);
  return stored;
}

export async function remove(db: IDBDatabase, id: string): Promise<void> {
  const tx = db.transaction("docs", "readwrite");
  const doc: StoredDoc | undefined = await result(tx.objectStore("docs").get(id));
  if (!doc) return;
  write(tx, { ...doc, updatedAt: stamp(doc), deleted: true });
  return committed(tx);
}

/**
 * Saves all docs or none, and only into an app without live docs.
 * Backup docs keep their `updatedAt`, so an old backup cannot beat newer edits on another device.
 */
export async function importDocs(db: IDBDatabase, docs: Change[] | Doc[]): Promise<StoredDoc[]> {
  const tx = db.transaction("docs", "readwrite");
  const existing: StoredDoc[] = await result(tx.objectStore("docs").getAll());
  if (existing.some((doc) => !doc.deleted)) throw new Error("this app already holds data");
  const now = Date.now();
  const saved = committed(tx);
  let stored: StoredDoc[];
  try {
    stored = docs.map((doc) => write(tx, { updatedAt: now, deleted: false, ...doc } as Doc));
  } catch (error) {
    // A throwing put leaves the transaction open, and it would commit the docs before it.
    tx.abort();
    saved.catch(() => {});
    throw error;
  }
  await saved;
  return stored;
}

/** Docs, running timer, sync cursor and stored user. */
export async function erase(db: IDBDatabase): Promise<void> {
  // First: a sync in another tab stores nothing once the user is gone.
  localStorage.clear();
  const tx = db.transaction("docs", "readwrite");
  tx.objectStore("docs").clear();
  await committed(tx);
}

/** Later than the replaced doc even when another device's clock ran ahead: the later time wins. */
const stamp = (replaced: StoredDoc | undefined) => Math.max(Date.now(), (replaced?.updatedAt ?? 0) + 1);

function write(tx: IDBTransaction, doc: Doc): StoredDoc {
  const stored = { ...doc, unsent: true };
  tx.objectStore("docs").put(stored);
  return stored;
}

export function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
