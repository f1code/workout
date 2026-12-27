import { z } from "zod";
import { lint } from "../core/lint.ts";
import { CycleFile } from "../core/schema.ts";
import { type Change, Doc, type StoredDoc } from "./store.ts";

const FORMAT = "workout-backup";

export const Backup = z
  .strictObject({
    format: z.literal(FORMAT),
    version: z.literal(1, "this app reads version 1 only"),
    docs: z.array(Doc),
  })
  .superRefine(({ docs }, ctx) => {
    // Home needs a cycle, and import works only in an empty app: the user would be stuck.
    if (!docs.some(({ kind, deleted }) => kind === "cycle" && !deleted)) {
      ctx.addIssue({ code: "custom", path: ["docs"], message: "the backup holds no cycle, or only deleted ones" });
    }
    const seen = new Set<string>();
    docs.forEach(({ id }, i) => {
      if (seen.has(id)) ctx.addIssue({ code: "custom", path: ["docs", i, "id"], message: `duplicate id "${id}"` });
      seen.add(id);
    });
  });

/** `path`: JSON path, or the item a lint finding names. Empty when the whole file is at fault. */
export type Problem = { path: string; message: string };
export type Parsed = { docs: Change[] | Doc[] } | { problems: Problem[] };

export function parseText(text: string): Parsed {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { problems: [{ path: "", message: `not valid JSON: ${(error as Error).message}` }] };
  }
  return parse(data);
}

/** Takes a cycle file or a backup. */
export function parse(data: unknown): Parsed {
  if (typeof data === "object" && data !== null && "format" in data && data.format === FORMAT) {
    const backup = Backup.safeParse(data);
    return backup.success ? { docs: backup.data.docs } : { problems: schemaProblems(backup.error) };
  }
  const file = CycleFile.safeParse(data);
  if (!file.success) return { problems: schemaProblems(file.error) };
  const findings = lint(file.data);
  if (findings.length) return { problems: findings.map(({ item, message }) => ({ path: item, message })) };
  return { docs: toDocs(file.data) };
}

/** Leaves out unfinished sessions: they stay on their device (PRD L13, S6). */
export function toBackup(stored: StoredDoc[]): string {
  const docs = stored
    .filter((doc) => doc.kind !== "session" || doc.body.finishedAt !== null)
    .map(({ unsent, ...doc }) => doc);
  return JSON.stringify({ format: FORMAT, version: 1, docs }, null, 2);
}

function toDocs({ profile, library, cycle: { prescriptions, ...cycle } }: CycleFile): Change[] {
  const uuid = crypto.randomUUID();
  return [
    { id: "profile", kind: "profile", body: profile },
    ...library.map((body): Change => ({ id: `exercise:${body.id}`, kind: "exercise", body })),
    { id: `cycle:${uuid}`, kind: "cycle", body: cycle },
    ...prescriptions.map(
      (body): Change => ({ id: `prescription:${uuid}:${body.exerciseId}`, kind: "prescription", body }),
    ),
  ];
}

function schemaProblems({ issues }: z.ZodError): Problem[] {
  return issues.map(({ path, message }) => ({ path: z.core.toDotPath(path), message }));
}
