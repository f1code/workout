import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { GenerateInput } from "../core/generate.ts";
import { main } from "./profile.ts";

let dir: string;
let out: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "workout-profile-"));
  out = join(dir, "profile.json");
});
afterEach(() => rmSync(dir, { recursive: true }));

const { profile } = windsurfCamp;

test("writes a file that generate takes, and prints the assumptions", async () => {
  const reply = { questions: [], profile, assumptions: ["Each handle weighs 2 kg.", "Weights are kg."] };
  expect(await main(["my kit", "--out", out], async () => reply)).toBe(
    `Wrote ${out}: 6 items.\nAssumed: Each handle weighs 2 kg.\nAssumed: Weights are kg.`,
  );
  const file = JSON.parse(readFileSync(out, "utf8"));
  expect(file).toEqual({ profile });
  expect(GenerateInput.parse({ ...file, goal: "Surf", minutesPerWeek: 135 }).profile).toEqual(profile);
});

test("questions fail the command and write no file", async () => {
  const reply = { questions: ["How old are you?", "What do the dumbbells weigh?"], profile: null, assumptions: [] };
  await expect(main(["some dumbbells", "--out", out], async () => reply)).rejects.toThrow(
    /How old are you\?\n.*What do the dumbbells weigh\?\n.*Add the answers to the text/,
  );
  expect(existsSync(out)).toBe(false);
});

test("writes no file when every answer is invalid, and names the findings", async () => {
  await expect(main(["my kit", "--out", out], async () => undefined)).rejects.toThrow(
    /No valid profile after 3 attempts[^]*no structured output[^]*delete .*llm/,
  );
  expect(existsSync(out)).toBe(false);
});

test("keeps a file created during the model call", async () => {
  const ask = async () => {
    writeFileSync(out, "corrected by hand");
    return { questions: [], profile, assumptions: [] };
  };
  await expect(main(["my kit", "--out", out], ask)).rejects.toThrow("EEXIST");
  expect(readFileSync(out, "utf8")).toBe("corrected by hand");
});

test("bad arguments and an existing file make no call", async () => {
  const ask = vi.fn();
  await expect(main(["--out", out], ask)).rejects.toThrow("usage");
  await expect(main([" ", "--out", out], ask)).rejects.toThrow("usage");
  await expect(main(["my", "kit", "--out", out], ask)).rejects.toThrow("usage");
  writeFileSync(out, "corrected by hand");
  await expect(main(["my kit", "--out", out], ask)).rejects.toThrow("exists");
  expect(readFileSync(out, "utf8")).toBe("corrected by hand");
  expect(ask).not.toHaveBeenCalled();
});
