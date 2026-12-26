import { hash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { DatabaseSync } from "node:sqlite";
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";

export const DB = process.env.DB ?? "workout.db";
/** Its hostname is the passkeys' RP ID: a change of domain invalidates every passkey. */
export const ORIGIN = process.env.ORIGIN ?? "http://localhost:8080";

const DAY_MS = 86_400_000;
const YEAR_S = 365 * 86_400;
const CHALLENGE_MS = 5 * 60_000;

export type Reply = { status: number; json?: unknown; cookie?: string };
type Body = Record<string, unknown>;

export function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  // WAL and the timeout: enroll.ts writes from a second process. Timeout first: the switch to WAL takes a lock.
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users (id),
      public_key BLOB NOT NULL,
      counter INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash BLOB PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users (id),
      expires_at INTEGER NOT NULL
    ) STRICT;
    -- user_id as key: one live link per account
    CREATE TABLE IF NOT EXISTS enrollments (
      user_id TEXT PRIMARY KEY REFERENCES users (id),
      token_hash BLOB NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL
    ) STRICT;
  `);
  return db;
}

/** `run` is synchronous: an await inside would let other requests write into this transaction. */
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite may have rolled back by itself, e.g. on a full disk.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

const sha256 = (token: string) => hash("sha256", token, "buffer");
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Creates the account when the name is new. A new link voids the account's old one. */
export function enrollmentLink(db: DatabaseSync, origin: string, name: string) {
  const now = Date.now();
  const { changes } = db
    .prepare("INSERT OR IGNORE INTO users (id, name, created_at) VALUES (?, ?, ?)")
    .run(randomUUID(), name, now);
  const { id } = db.prepare("SELECT id FROM users WHERE name = ?").get(name)!;
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT OR REPLACE INTO enrollments (user_id, token_hash, expires_at) VALUES (?, ?, ?)").run(
    id!,
    sha256(token),
    now + DAY_MS,
  );
  // After #: the token stays out of server logs.
  return { created: changes === 1, link: `${origin}/enroll#${token}` };
}

export function createAuth(db: DatabaseSync, origin: string) {
  const rpID = new URL(origin).hostname;
  // ponytail: in memory, so a restart during a sign-in means trying again, and nothing caps the count.
  // Move to SQLite when the server runs as two processes; rate-limit when strangers find the site.
  const challenges = new Map<string, number>();

  function issue<Options extends { challenge: string }>(options: Options): Reply {
    const now = Date.now();
    for (const [challenge, expiresAt] of challenges) if (expiresAt <= now) challenges.delete(challenge);
    challenges.set(options.challenge, now + CHALLENGE_MS);
    return { status: 200, json: options };
  }

  /** Single use. */
  function take(challenge: string): boolean {
    const expiresAt = challenges.get(challenge) ?? 0;
    challenges.delete(challenge);
    return expiresAt > Date.now();
  }

  const cookie = (token: string, maxAge: number) =>
    `__Host-session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
  const tokenOf = (req: IncomingMessage) => /(?:^|; )__Host-session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1] ?? "";

  function userOf(req: IncomingMessage): string | null {
    const session = db
      .prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?")
      .get(sha256(tokenOf(req)), Date.now());
    return session ? (session.user_id as string) : null;
  }

  /** Renews when the token already has a session. */
  function session(userId: string, token = randomBytes(32).toString("base64url")): Reply {
    const now = Date.now();
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
    db.prepare("INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      sha256(token),
      userId,
      now + YEAR_S * 1000,
    );
    db.prepare("UPDATE users SET last_used_at = ? WHERE id = ?").run(now, userId);
    return { status: 200, json: { user: userId }, cookie: cookie(token, YEAR_S) };
  }

  const enrollee = (token: unknown) =>
    db
      .prepare(
        "SELECT id, name FROM users JOIN enrollments ON user_id = id WHERE token_hash = ? AND enrollments.expires_at > ?",
      )
      .get(sha256(text(token)), Date.now()) as { id: string; name: string } | undefined;

  /** Used, expired or replaced link. */
  const GONE: Reply = { status: 410 };

  // Logged: a wrong ORIGIN refuses every passkey, and the 400 alone does not say so.
  const refused = (error: Error) => console.warn(`passkey refused: ${error.message}`);

  return {
    /** The only auth check: every route outside `open` goes through it. */
    userOf,

    /** Answered without a session. Keys: method and path. */
    open: {
      "POST /api/enroll/options": async ({ token }: Body) => {
        const user = enrollee(token);
        if (!user) return GONE;
        return issue(
          await generateRegistrationOptions({
            rpName: "Workout",
            rpID,
            userName: user.name,
            // Stable per account, so a second enrollment overwrites the old passkey in the manager.
            userID: new TextEncoder().encode(user.id),
            attestationType: "none",
            authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
          }),
        );
      },

      /** Body: `{ token, response }`. */
      "POST /api/enroll": async ({ token, response }: Body) => {
        if (!enrollee(token)) return GONE;
        const verified = await verifyRegistrationResponse({
          response: response as RegistrationResponseJSON,
          expectedChallenge: take,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: false,
        }).catch(refused);
        if (!verified?.registrationInfo) return { status: 400 };
        const { id, publicKey, counter } = verified.registrationInfo.credential;

        return transaction(db, () => {
          // Again: another request may have used the link during the verification.
          const user = enrollee(token);
          if (!user) return GONE;
          db.prepare("DELETE FROM enrollments WHERE user_id = ?").run(user.id);
          db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(user.id);
          db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
          db.prepare("INSERT INTO passkeys (id, user_id, public_key, counter) VALUES (?, ?, ?, ?)").run(
            id,
            user.id,
            publicKey,
            counter,
          );
          return session(user.id);
        });
      },

      "POST /api/sign-in/options": async () =>
        issue(await generateAuthenticationOptions({ rpID, userVerification: "preferred" })),

      /** Body: the browser's response. 401: the server holds no such passkey. */
      "POST /api/sign-in": async (response: Body) => {
        const id = text(response.id);
        const passkey = db.prepare("SELECT user_id, public_key, counter FROM passkeys WHERE id = ?").get(id) as
          | { user_id: string; public_key: Uint8Array<ArrayBuffer>; counter: number }
          | undefined;
        if (!passkey) return { status: 401 };
        const result = await verifyAuthenticationResponse({
          response: response as unknown as AuthenticationResponseJSON,
          expectedChallenge: take,
          expectedOrigin: origin,
          expectedRPID: rpID,
          credential: { id, publicKey: passkey.public_key, counter: passkey.counter },
          requireUserVerification: false,
        }).catch(refused);
        if (!result?.verified) return { status: 400 };
        const { changes } = db
          .prepare("UPDATE passkeys SET counter = ? WHERE id = ?")
          .run(result.authenticationInfo.newCounter, id);
        // An enrollment during the verification replaced this passkey.
        return changes ? session(passkey.user_id) : { status: 401 };
      },
    } as Record<string, (body: Body) => Promise<Reply>>,

    /** Answered only with a session. Synchronous: a session that ends during an await must not be renewed. */
    signedIn: {
      "GET /api/session": (req, userId) => session(userId, tokenOf(req)),
      "DELETE /api/session": (req) => {
        db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(tokenOf(req)));
        return { status: 204, cookie: cookie("", 0) };
      },
    } as Record<string, (req: IncomingMessage, userId: string) => Reply>,
  };
}
