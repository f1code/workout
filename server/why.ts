// One-time, laptop only: writes the "Why" texts the active cycle of a backup lacks.
// node server/why.ts <backup.json> [--out why.json]
// Read and correct the file, then push it with server/push-why.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { type Ask, askUntilValid, type Findings, outputJsonSchema, schemaFindings, WHY_RULE } from "../core/generate.ts";
import { libraryOf, liveCycle, prescriptionsOf } from "../web/session.ts";
import { Backup } from "../web/transfer.ts";
import { noValid, runCommand } from "./generate.ts";
import { WhyFile, Whys } from "./push-why.ts";

const Reply = z.strictObject({ whys: Whys });
type Reply = z.infer<typeof Reply>;

function check(ids: string[], output: unknown): Reply | Findings {
  const reply = Reply.safeParse(output);
  if (!reply.success) return { findings: schemaFindings(reply.error) };
  const given = reply.data.whys.map(({ exerciseId }) => exerciseId);
  const findings = [
    ...ids.filter((id) => !given.includes(id)).map((id) => `no text for "${id}"`),
    ...given.filter((id) => !ids.includes(id)).map((id) => `"${id}" is not in the list`),
  ];
  return findings.length ? { findings } : reply.data;
}

/** Returns the line to print. */
export async function main(argv: string[], ask: Ask): Promise<string> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { out: { type: "string", default: "why.json" } },
  });
  const [backupPath, ...rest] = positionals;
  if (backupPath === undefined || rest.length) {
    throw new Error("usage: node server/why.ts <backup.json> [--out why.json]");
  }
  if (resolve(values.out) === resolve(backupPath)) throw new Error(`--out would overwrite the backup ${backupPath}`);
  const docs = Backup.parse(JSON.parse(readFileSync(backupPath, "utf8"))).docs.map((doc) => ({ ...doc, unsent: false }));
  // `Backup` requires a live cycle.
  const cycle = liveCycle(docs)!;

  const library = new Map(libraryOf(docs).map((e) => [e.id, e]));
  const lacking = prescriptionsOf(docs, cycle.id).flatMap(({ exerciseId, slot, focus, why }) => {
    const exercise = library.get(exerciseId);
    if (why || !exercise) return [];
    return [{ id: exerciseId, name: exercise.name, pattern: exercise.pattern, slot, focus }];
  });
  if (!lacking.length) return "No text missing. Wrote no file.";

  const prompt = `Say why each exercise is in this user's training cycle.

# Goal
${cycle.body.goal}

# Exercises
${lacking.map((e) => JSON.stringify(e)).join("\n")}

# Rules
- "whys" holds one entry per exercise above, its id as "exerciseId".
- ${WHY_RULE}`;
  const ids = lacking.map(({ id }) => id);
  const result = await askUntilValid(prompt, outputJsonSchema(Reply), ask, (output) => check(ids, output));
  if ("findings" in result) throw noValid("texts", result.findings);
  const file: z.infer<typeof WhyFile> = { cycleId: cycle.id, whys: result.whys };
  writeFileSync(values.out, `${JSON.stringify(file, null, 2)}\n`);
  return `Wrote ${values.out}: ${result.whys.length} texts.`;
}

if (import.meta.main) await runCommand(main);
