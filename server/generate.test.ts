import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GenerateInput } from "../core/generate.ts";
import { proposalOf } from "../core/fixtures/proposal.ts";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { cached, main, readResult, runClaude, runCommand } from "./generate.ts";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "workout-generate-")); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true });
});

test("cache: same prompt and schema call once, a change of either calls again", async () => {
  const call = vi.fn((_args: string[], prompt: string): unknown => ({ prompt }));
  const cache = join(dir, "llm");
  const ask = cached(cache, call);
  expect(await ask("a", { type: "object" })).toEqual({ prompt: "a" });
  expect(await cached(cache, call)("a", { type: "object" })).toEqual({ prompt: "a" });
  expect(call).toHaveBeenCalledTimes(1);
  await ask("b", { type: "object" });
  await ask("a", { type: "array" });
  expect(call).toHaveBeenCalledTimes(3);
});

test("claude runs without tools, settings, MCP servers or memory, and with the schema", async () => {
  const call = vi.fn((_args: string[], _prompt: string): unknown => ({}));
  await cached(dir, call)("a", { type: "object" });
  const args = call.mock.calls[0]![0];
  const valueOf = (flag: string) => args[args.indexOf(flag) + 1];
  for (const flag of ["-p", "--strict-mcp-config", "--no-session-persistence", "--system-prompt"]) expect(args).toContain(flag);
  for (const flag of ["--tools", "--setting-sources"]) expect(valueOf(flag)).toBe("");
  expect(valueOf("--settings")).toBe('{"autoMemoryEnabled":false}');
  expect(valueOf("--model")).toBe("claude-opus-5-6");
  expect(valueOf("--effort")).toBe("medium");
  expect(valueOf("--output-format")).toBe("json");
  expect(valueOf("--json-schema")).toBe('{"type":"object"}');
});

test("cache skips a missing output", async () => {
  const call = vi.fn(() => undefined);
  const ask = cached(dir, call);
  await ask("a", {});
  await ask("a", {});
  expect(call).toHaveBeenCalledTimes(2);
});

test("reads claude's result, alone or last in a list", () => {
  const result = { type: "result", subtype: "success", is_error: false, structured_output: { a: 1 } };
  expect(readResult(JSON.stringify(result))).toEqual({ a: 1 });
  expect(readResult(JSON.stringify([{ type: "system" }, result]))).toEqual({ a: 1 });
});

test("claude gets the prompt on stdin, an empty folder and no API key", () => {
  const script = `#!${process.execPath}
const fs = require("node:fs");
const structured_output = {
  args: process.argv.slice(2),
  prompt: fs.readFileSync(0, "utf8"),
  cwd: process.cwd(),
  files: fs.readdirSync("."),
  hasKey: "ANTHROPIC_API_KEY" in process.env,
};
console.log(JSON.stringify({ subtype: "success", is_error: false, structured_output }));
`;
  writeFileSync(join(dir, "claude"), script, { mode: 0o755 });
  vi.stubEnv("PATH", `${dir}${delimiter}${process.env.PATH}`);
  vi.stubEnv("ANTHROPIC_API_KEY", "dummy");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const seen: any = runClaude(["--flag"], "Design a cycle");
  expect(seen).toMatchObject({ args: ["--flag"], prompt: "Design a cycle", files: [], hasKey: false });
  expect(existsSync(seen.cwd)).toBe(false);
});

test("throws when claude is not installed", () => {
  vi.stubEnv("PATH", dir);
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() => runClaude([], "a")).toThrow("ENOENT");
});

test("a missing structured output is undefined; other failures throw", () => {
  expect(readResult('{"subtype":"success","is_error":false,"result":"Sorry"}')).toBeUndefined();
  expect(readResult('{"subtype":"error_max_structured_output_retries","is_error":true}')).toBeUndefined();
  expect(() => readResult('{"subtype":"success","is_error":true,"result":"Not logged in"}')).toThrow("Not logged in");
  expect(() => readResult('{"subtype":"error_during_execution","is_error":true,"errors":["no network"]}')).toThrow("no network");
  expect(() => readResult("", "unknown option")).toThrow("unknown option");
});

const { profile, library } = windsurfCamp;
const proposal = proposalOf([]);

test("writes the cycle, with 135 minutes per week by default", async () => {
  const input = join(dir, "input.json");
  const out = join(dir, "out.json");
  writeFileSync(input, JSON.stringify({ profile, library, cycle: "ignored" }));
  expect(await main([input, "Surf", "--out", out], async () => proposal)).toBe(`Wrote ${out}: 30 exercises.`);
  expect(JSON.parse(readFileSync(out, "utf8")).cycle).toMatchObject({ goal: "Surf", minutesPerWeek: 135, totalMinutes: 1620 });

  await main([input, "Surf", "--minutes", "90", "--out", out], async () => proposal);
  expect(JSON.parse(readFileSync(out, "utf8")).cycle.totalMinutes).toBe(1080);
});

test("writes no file when the checks fail, and names the findings", async () => {
  const input = join(dir, "input.json");
  const out = join(dir, "out.json");
  writeFileSync(input, JSON.stringify({ profile, library }));
  await expect(main([input, "Surf", "--out", out], async () => undefined)).rejects.toThrow(
    /after 3 attempts[^]*the answer held no structured output/,
  );
  expect(existsSync(out)).toBe(false);
});

test("runCommand prints the result, or the error with exit code 1", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const before = process.exitCode;
  try {
    await runCommand(async () => "Wrote it");
    expect(log).toHaveBeenCalledWith("Wrote it");
    expect(process.exitCode).toBe(before);

    await runCommand(async () => { throw new Error("How old are you?"); });
    expect(error).toHaveBeenLastCalledWith("How old are you?");
    expect(process.exitCode).toBe(1);

    await runCommand(async () => { GenerateInput.parse({ profile, goal: " ", minutesPerWeek: 135 }); return ""; });
    expect(error).toHaveBeenLastCalledWith(expect.stringMatching(/→ at goal/));
  } finally {
    process.exitCode = before;
  }
});

test("bad arguments make no call", async () => {
  const input = join(dir, "input.json");
  writeFileSync(input, JSON.stringify({ profile }));
  const ask = vi.fn();
  await expect(main([input], ask)).rejects.toThrow("usage");
  await expect(main([input, "Surf", "camp"], ask)).rejects.toThrow("usage");
  await expect(main([input, "Surf", "--minutes", "abc"], ask)).rejects.toThrow("minutesPerWeek");
  await expect(main([input, "Surf", "--out", input], ask)).rejects.toThrow("overwrite");
  expect(ask).not.toHaveBeenCalled();
});
