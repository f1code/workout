import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { type Reply, transaction } from "./auth.ts";

// z.object drops fields outside the envelope, such as the client's `unsent`.
const Push = z.object({
  docs: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.string().min(1),
      // Contents unchecked: an old server must store what a newer app sends.
      body: z.record(z.string(), z.unknown()),
      updatedAt: z.int().nonnegative(),
      deleted: z.boolean(),
    }),
  ),
});

export function createDocs(db: DatabaseSync) {
  // Key (user_id, id): ids such as `profile` repeat across accounts. Deleted docs stay, body included:
  // a device offline for months still needs the mark.
  db.exec(`
    CREATE TABLE IF NOT EXISTS docs (
      user_id TEXT NOT NULL REFERENCES users (id),
      id TEXT NOT NULL,
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (user_id, id),
      -- the pull's index
      UNIQUE (user_id, seq)
    ) STRICT;
  `);

  // seq starts from the clock: after a restore from backup, new writes still land above the cursors devices hold.
  // Equal updated_at keeps the stored doc.
  const upsert = db.prepare(`
    INSERT INTO docs (user_id, id, kind, body, updated_at, deleted, seq)
    VALUES (:user, :id, :kind, :body, :updatedAt, :deleted,
      max(:now, (SELECT coalesce(max(seq), 0) + 1 FROM docs WHERE user_id = :user)))
    ON CONFLICT (user_id, id) DO UPDATE SET
      kind = excluded.kind, body = excluded.body, updated_at = excluded.updated_at,
      deleted = excluded.deleted, seq = excluded.seq
    WHERE excluded.updated_at > docs.updated_at
  `);
  const after = db.prepare(
    "SELECT id, kind, body, updated_at AS updatedAt, deleted FROM docs WHERE user_id = ? AND seq > ? ORDER BY seq",
  );
  const highest = db.prepare("SELECT coalesce(max(seq), 0) AS cursor FROM docs WHERE user_id = ?");

  return {
    /** Body: `{ docs }`. All or none; a doc no later than the stored one is skipped without error. */
    push(userId: string, body: unknown): Reply {
      const push = Push.safeParse(body);
      if (!push.success) return { status: 400 };
      const now = Date.now();
      transaction(db, () => {
        for (const doc of push.data.docs) {
          upsert.run({ ...doc, user: userId, body: JSON.stringify(doc.body), deleted: Number(doc.deleted), now });
        }
      });
      return { status: 204 };
    },

    /** `?cursor=N` → `{ docs, cursor }`: the docs with `seq > N`, the caller's own pushes and deleted docs among them. */
    pull(userId: string, url: string): Reply {
      const param = new URL(url, "http://localhost").searchParams.get("cursor") ?? "0";
      const cursor = Number(param);
      if (!/^\d+$/.test(param) || !Number.isSafeInteger(cursor)) return { status: 400 };
      // ponytail: no paging, one reply holds every doc after the cursor (a cycle is 62 docs, 33 kB).
      // Add a limit when a first pull nears nginx's 60 s.
      const docs = after.all(userId, cursor);
      return {
        status: 200,
        json: {
          docs: docs.map((doc) => ({ ...doc, body: JSON.parse(doc.body as string), deleted: doc.deleted === 1 })),
          cursor: highest.get(userId)!.cursor,
        },
      };
    },
  };
}
