import { erase, readAll, type StoredDoc } from "./store.ts";

/** The last user signed in on this device. With one stored, the app opens without the server. */
export function storedUser(): string | null {
  try {
    return localStorage.getItem("user");
  } catch {
    return null;
  }
}

/** Erases first unless `user` is the stored one, then reads the docs. */
export async function signInAs(db: IDBDatabase, user: string): Promise<StoredDoc[]> {
  if (localStorage.getItem("user") !== user) {
    await erase(db);
    localStorage.setItem("user", user);
  }
  return readAll(db);
}

/** False when the server gives no answer or fails: the app stays open offline. */
export async function sessionEnded(): Promise<boolean> {
  try {
    const res = await fetch("/api/session", { signal: AbortSignal.timeout(5000) });
    if (res.status === 401) return true;
    // Another user's session: they enrolled in this browser and left before "Continue here".
    return res.ok && (await res.json()).user !== storedUser();
  } catch {
    return false;
  }
}

/** Throws with nothing erased unless the server ended the session, or had none (401). */
export async function signOut(db: IDBDatabase): Promise<void> {
  const { ok, status } = await fetch("/api/session", { method: "DELETE" });
  if (!ok && status !== 401) throw new Error(`server answered ${status}`);
  await erase(db);
}

/** `action` completes "Could not …". `unused`: the user cancelled, or the device holds no passkey. The browser reports both alike. */
export function explain(error: unknown, action: string, unused?: string): string {
  const { name, message, status } = error as Error & { status?: number };
  // fetch rejects with a TypeError; the passkey library wraps its own in another class.
  if (error instanceof TypeError) return "No connection. Connect to the internet and try again.";
  if (unused && name === "NotAllowedError") return unused;
  if (status === 401) return "The server does not know this passkey. Ask for a new enrollment link.";
  if (status === 410) return "This link was used, was replaced or has expired. Ask for a new link.";
  return `Could not ${action}. Try again. (${message})`;
}
