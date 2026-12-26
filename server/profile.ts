// node server/profile.ts "<text>" [--out profile.json]
import { existsSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Ask } from "../core/generate.ts";
import { convertProfile } from "../core/profile.ts";
import { noValid, runCommand } from "./generate.ts";

/** Returns the lines to print. */
export async function main(argv: string[], ask: Ask): Promise<string> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { out: { type: "string", default: "profile.json" } },
  });
  const [text, ...rest] = positionals;
  if (!text?.trim() || rest.length) throw new Error('usage: node server/profile.ts "<text>" [--out profile.json]');
  // The user corrects this file by hand.
  if (existsSync(values.out)) throw new Error(`${values.out} exists: delete it or pass another --out.`);
  const result = await convertProfile(text, ask);
  if ("findings" in result) throw noValid("profile", result.findings);
  if ("questions" in result) {
    throw new Error(
      [
        ...result.questions.map((q) => `- ${q}`),
        "No file written. Add the answers to the text, in full sentences that name the item, and run again.",
      ].join("\n"),
    );
  }
  const { profile, assumptions } = result;
  writeFileSync(values.out, `${JSON.stringify({ profile }, null, 2)}\n`, { flag: "wx" });
  const count = profile.equipment.length;
  return [`Wrote ${values.out}: ${count} ${count === 1 ? "item" : "items"}.`, ...assumptions.map((a) => `Assumed: ${a}`)].join("\n");
}

if (import.meta.main) await runCommand(main);
