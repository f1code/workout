import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useEffect, useRef, useState } from "react";
import { App } from "./App.tsx";
import { sessionEnded, signInAs, storedUser } from "./account.ts";
import type { StoredDoc } from "./store.ts";

/** Shows the app at once to a user this device knows: it must open offline. */
export function Gate({ db, initialDocs }: { db: IDBDatabase; initialDocs: StoredDoc[] }) {
  const [docs, setDocs] = useState(initialDocs);
  const [shown, setShown] = useState<"enroll" | "sign-in" | "app">(() =>
    location.pathname === "/enroll" ? "enroll" : storedUser() ? "app" : "sign-in",
  );

  // Once, as the app opens: a session that ends later must not interrupt a workout.
  // Local data and the stored user stay: the same user signs in again and loses nothing.
  useEffect(() => {
    if (shown === "app") void sessionEnded().then((ended) => ended && setShown("sign-in"));
  }, []);

  const lastShown = useRef(shown);
  // The control that held focus is gone.
  useEffect(() => {
    if (shown === lastShown.current) return;
    lastShown.current = shown;
    document.querySelector("h1")?.focus();
  }, [shown]);

  async function enter(user: string) {
    setDocs(await signInAs(db, user));
    // No navigation from /enroll: an old service worker would answer / with its old shell.
    history.replaceState(null, "", "/");
    setShown("app");
  }

  if (shown === "enroll") return <Enroll onSignedIn={enter} />;
  if (shown === "sign-in") return <SignIn onSignedIn={enter} />;
  return <App db={db} initialDocs={docs} />;
}

type ScreenProps = { onSignedIn: (user: string) => Promise<void> };

function SignIn({ onSignedIn }: ScreenProps) {
  const { error, busy, attempt } = useAttempt(
    "No passkey was used. Try again, or ask for an enrollment link if this device has none.",
  );
  const signIn = () =>
    attempt("sign in", async () => {
      const optionsJSON = await post("/api/sign-in/options");
      const { user } = await post("/api/sign-in", await startAuthentication({ optionsJSON }));
      await onSignedIn(user);
    });

  return (
    <main>
      <h1 tabIndex={-1}>Workout</h1>
      <p>Sign in with your passkey.</p>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button className="btn btn-primary" aria-disabled={busy} onClick={signIn}>
          Sign in
        </button>
      </div>
    </main>
  );
}

function Enroll({ onSignedIn }: ScreenProps) {
  const [user, setUser] = useState<string>();
  const { error, busy, attempt } = useAttempt("No passkey was saved. Try again.");
  const create = () =>
    attempt("save the passkey", async () => {
      const token = location.hash.slice(1);
      const optionsJSON = await post("/api/enroll/options", { token });
      const response = await startRegistration({ optionsJSON });
      setUser((await post("/api/enroll", { token, response })).user);
    });

  // The gate moves focus between its screens; this change happens inside one.
  useEffect(() => {
    if (user) document.querySelector("h1")?.focus();
  }, [user]);

  if (user) {
    return (
      <main>
        <h1 tabIndex={-1}>Passkey saved</h1>
        <p>On a phone, open Workout from the home screen and sign in there.</p>
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button className="btn" aria-disabled={busy} onClick={() => attempt("open the app", () => onSignedIn(user))}>
            Continue here
          </button>
        </div>
      </main>
    );
  }
  return (
    <main>
      <h1 tabIndex={-1}>Set up sign-in</h1>
      <p>Create a passkey for Workout. You then sign in with Face ID, a fingerprint or the device's lock: nothing to type.</p>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        {/* A tap starts it: Safari refuses a passkey prompt the page opens by itself. */}
        <button className="btn btn-primary" aria-disabled={busy} onClick={create}>
          Create passkey
        </button>
      </div>
    </main>
  );
}

/** `unused`: what to say when no passkey came back (see `explain`). */
function useAttempt(unused: string) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  /** `action` completes "Could not …". */
  async function attempt(action: string, run: () => Promise<void>) {
    // The button is aria-disabled, not disabled: that would drop the focus a retry needs.
    if (busy) return;
    setError(undefined);
    setBusy(true);
    try {
      await run();
    } catch (error) {
      setError(explain(error, action, unused));
    }
    setBusy(false);
  }
  return { error, busy, attempt };
}

async function post(path: string, body: unknown = {}) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Object.assign(new Error(`server answered ${res.status}`), { status: res.status });
  return res.json();
}

/** `unused`: the user cancelled, or the device holds no passkey. The browser reports both alike. */
export function explain(error: unknown, action: string, unused: string): string {
  const { name, message, status } = error as Error & { status?: number };
  // fetch rejects with a TypeError; the passkey library wraps its own in another class.
  if (error instanceof TypeError) return "No connection. Connect to the internet and try again.";
  if (name === "NotAllowedError") return unused;
  if (status === 401) return "The server does not know this passkey. Ask for a new enrollment link.";
  if (status === 410) return "This link was used, was replaced or has expired. Ask for a new link.";
  return `Could not ${action}. Try again. (${message})`;
}
