// node server/generate.ts <input.json> "<goal>" [--minutes 135] [--out cycle.json]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { type Ask, generate, RETRIES } from "../core/generate.ts";

const CACHE = join(import.meta.dirname, "../.cache/llm");

const claudeArgs = (schema: object) => [
  "-p",
  "--model", "claude-opus-5-6",
  "--effort", "medium",
  "--tools", "",
  "--setting-sources", "",
  "--strict-mcp-config",
  "--no-session-persistence",
  "--settings", '{"autoMemoryEnabled":false}',
  // The default prompt carries cwd and git status.
  "--system-prompt", "You are an experienced strength and conditioning coach. You answer with structured output only.",
  "--output-format", "json",
  "--json-schema", JSON.stringify(schema),
];

export function runClaude(args: string[], prompt: string): unknown {
  console.error("Asking the model; this can take minutes.");
  const cwd = mkdtempSync(join(tmpdir(), "workout-llm-"));
  try {
    const { error, stdout, stderr } = spawnSync("claude", args, {
      cwd,
      input: prompt,
      encoding: "utf8",
      maxBuffer: Infinity,
      // With a key set, Claude Code bills the API instead of the login.
      env: { ...process.env, ANTHROPIC_API_KEY: undefined },
    });
    if (error) throw error;
    return readResult(stdout, stderr);
  } finally {
    rmSync(cwd, { recursive: true });
  }
}

/** Undefined: the model gave no structured output, so a retry may help. Every other failure throws. */
export function readResult(stdout: string, stderr = ""): unknown {
  let result;
  try {
    result = [JSON.parse(stdout)].flat().at(-1);
  } catch {
    throw new Error(`claude printed no JSON: ${stderr || stdout}`);
  }
  if (result?.subtype === "error_max_structured_output_retries") return undefined;
  if (result?.subtype !== "success" || result.is_error) {
    throw new Error(`claude failed: ${result?.result ?? result?.errors?.join("; ") ?? stdout}`);
  }
  return result.structured_output;
}

export function cached(dir: string, call: typeof runClaude): Ask {
  return async (prompt, schema) => {
    const args = claudeArgs(schema);
    const file = join(dir, `${createHash("sha256").update(JSON.stringify([args, prompt])).digest("hex")}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
    const output = call(args, prompt);
    if (output !== undefined) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify(output));
    }
    return output;
  };
}

export const noValid = (what: string, findings: string[]) =>
  new Error(
    [
      `No valid ${what} after ${RETRIES + 1} attempts. The last one failed on:`,
      ...findings,
      `To try again, delete ${CACHE}.`,
    ].join("\n"),
  );

/** Returns the line to print. */
export async function main(argv: string[], ask: Ask): Promise<string> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { minutes: { type: "string", default: "135" }, out: { type: "string", default: "cycle.json" } },
  });
  const [inputPath, goal, ...rest] = positionals;
  if (inputPath === undefined || goal === undefined || rest.length) {
    throw new Error('usage: node server/generate.ts <input.json> "<goal>" [--minutes 135] [--out cycle.json]');
  }
  if (resolve(values.out) === resolve(inputPath)) throw new Error(`--out would overwrite the input ${inputPath}`);
  const input = { ...JSON.parse(readFileSync(inputPath, "utf8")), goal, minutesPerWeek: Number(values.minutes) };
  const result = await generate(input, ask);
  if ("findings" in result) throw noValid("cycle", result.findings);
  writeFileSync(values.out, `${JSON.stringify(result.file, null, 2)}\n`);
  return `Wrote ${values.out}: ${result.file.cycle.prescriptions.length} exercises.`;
}

export async function runCommand(command: typeof main): Promise<void> {
  try {
    console.log(await command(process.argv.slice(2), cached(CACHE, runClaude)));
  } catch (error) {
    console.error(error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message);
    process.exitCode = 1;
  }
}

if (import.meta.main) await runCommand(main);
