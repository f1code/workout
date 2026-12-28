import { z } from "zod";
import { lint } from "../core/lint.ts";
import { CycleFile, type Exercise, type Prescription } from "../core/schema.ts";
import { prescriptionId } from "./session.ts";
import { type Change, Doc, type StoredDoc } from "./store.ts";

const FORMAT = "workout-backup";

export const Backup = z
  .strictObject({
    format: z.literal(FORMAT),
    version: z.literal(1, "this app reads version 1 only"),
    docs: z.array(Doc),
  })
  .superRefine(({ docs }, ctx) => {
    // Home needs a cycle: in an empty app the user would be stuck.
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
export type Problems = { problems: Problem[] };
export type Parsed = { docs: Change[] | Doc[] } | Problems;

/** `read`: `parse` or `parseBackup`. */
export function parseText<P extends Parsed>(text: string, read: (data: unknown) => P): P | Problems {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { problems: [{ path: "", message: `not valid JSON: ${(error as Error).message}` }] };
  }
  return read(data);
}

const isBackup = (data: unknown) =>
  typeof data === "object" && data !== null && "format" in data && data.format === FORMAT;

export function parseBackup(data: unknown): { docs: Doc[] } | Problems {
  if (!isBackup(data)) {
    return { problems: [{ path: "", message: "This is not a backup. Pick a file from Export data, or one made from it." }] };
  }
  const backup = Backup.safeParse(data);
  return backup.success ? { docs: backup.data.docs } : { problems: schemaProblems(backup.error) };
}

/** Takes a cycle file or a backup. */
export function parse(data: unknown): Parsed {
  if (isBackup(data)) return parseBackup(data);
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

export const itemChanges = (cycleId: string, exercises: Exercise[], prescriptions: Prescription[]): Change[] => [
  ...exercises.map((body): Change => ({ id: `exercise:${body.id}`, kind: "exercise", body })),
  ...prescriptions.map((body): Change => ({ id: prescriptionId(cycleId, body.exerciseId), kind: "prescription", body })),
];

function toDocs({ profile, library, cycle: { prescriptions, ...cycle } }: CycleFile): Change[] {
  const cycleId = `cycle:${crypto.randomUUID()}`;
  return [
    { id: "profile", kind: "profile", body: profile },
    { id: cycleId, kind: "cycle", body: cycle },
    ...itemChanges(cycleId, library, prescriptions),
  ];
}

function schemaProblems({ issues }: z.ZodError): Problem[] {
  return issues.map(({ path, message }) => ({ path: z.core.toDotPath(path), message }));
}
