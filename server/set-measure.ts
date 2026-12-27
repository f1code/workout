// One-time: Suitcase carry in one account becomes weight_duration. Update every device first.
// node server/set-measure.ts <name>
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { loadsFor } from "../core/progression.ts";
import { Exercise, Profile } from "../core/schema.ts";
import { DB, openDb } from "./auth.ts";
import { createDocs } from "./docs.ts";

const ID = "exercise:suitcase-carry";

/** Returns the line to print. */
export function setMeasure(db: DatabaseSync, name: string): string {
  const user = db.prepare("SELECT id FROM users WHERE name = ?").get(name)?.id as string | undefined;
  if (!user) throw new Error(`no account "${name}"`);

  const docs = createDocs(db);
  const find = db.prepare("SELECT body, updated_at AS updatedAt FROM docs WHERE user_id = ? AND id = ? AND deleted = 0");
  const read = (id: string) => {
    const stored = find.get(user, id);
    if (!stored) throw new Error(`the account holds no ${id}`);
    return { body: JSON.parse(stored.body as string), updatedAt: stored.updatedAt as number };
  };

  const { body: old, updatedAt } = read(ID);
  if (old.measure === "weight_duration") return `${ID} already has weight_duration.`;
  if (old.measure !== "duration") throw new Error(`${ID} has measure ${old.measure}, not duration`);
  const body = { ...old, measure: "weight_duration" };
  const { error, data: exercise } = Exercise.safeParse(body);
  if (error) throw new Error(`${ID}: ${z.prettifyError(error)}`);
  const { equipment } = Profile.parse(read("profile").body);
  if (!loadsFor(exercise, equipment).length) throw new Error(`${ID} does not name exactly one profile item with loads`);

  const doc = { id: ID, kind: "exercise", body, updatedAt: Math.max(Date.now(), updatedAt + 1), deleted: false };
  const { status } = docs.push(user, { docs: [doc] });
  if (status !== 204) throw new Error(`push failed with status ${status}`);
  return `${ID} now has weight_duration.`;
}

if (import.meta.main) {
  const name = process.argv.slice(2).join(" ").trim();
  if (!name) throw new Error("usage: node server/set-measure.ts <name>");
  const db = openDb(DB);
  try {
    console.log(setMeasure(db, name));
  } finally {
    db.close();
  }
}
