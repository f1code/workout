// One-time: puts the texts of server/why.ts into one account's cycle.
// node server/push-why.ts <name> < why.json
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { Prescription, unique, Why } from "../core/schema.ts";
import { DB, openDb } from "./auth.ts";
import { createDocs } from "./docs.ts";

export const Whys = z
  .array(z.strictObject({ exerciseId: Prescription.shape.exerciseId, why: Why }))
  .superRefine(unique("exerciseId", "text for"));

export const WhyFile = z.strictObject({ cycleId: z.string().startsWith("cycle:"), whys: Whys });

/** All texts or none. Returns the line to print. */
export function pushWhy(db: DatabaseSync, name: string, input: unknown): string {
  const { cycleId, whys } = WhyFile.parse(input);
  const user = db.prepare("SELECT id FROM users WHERE name = ?").get(name)?.id as string | undefined;
  if (!user) throw new Error(`no account "${name}"`);

  const docs = createDocs(db);
  const find = db.prepare("SELECT body, updated_at AS updatedAt FROM docs WHERE user_id = ? AND id = ? AND deleted = 0");
  const changed = whys.flatMap(({ exerciseId, why }) => {
    const id = `${cycleId.replace("cycle:", "prescription:")}:${exerciseId}`;
    const stored = find.get(user, id);
    if (!stored) throw new Error(`the account holds no ${id}`);
    const old = JSON.parse(stored.body as string);
    const body = { ...old, why };
    const { error } = Prescription.safeParse(body);
    if (error) throw new Error(`${id}: ${z.prettifyError(error)}`);
    if (old.why === why) return [];
    const updatedAt = Math.max(Date.now(), (stored.updatedAt as number) + 1);
    return [{ id, kind: "prescription", body, updatedAt, deleted: false }];
  });

  const { status } = docs.push(user, { docs: changed });
  if (status !== 204) throw new Error(`push failed with status ${status}`);
  return `${changed.length} texts written, ${whys.length - changed.length} already there.`;
}

if (import.meta.main) {
  const name = process.argv.slice(2).join(" ").trim();
  if (!name) throw new Error("usage: node server/push-why.ts <name> < why.json");
  const input = JSON.parse(readFileSync(0, "utf8"));
  const db = openDb(DB);
  try {
    console.log(pushWhy(db, name, input));
  } finally {
    db.close();
  }
}
