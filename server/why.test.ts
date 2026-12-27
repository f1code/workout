import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { fakeModel } from "../core/fixtures/model.ts";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { WHY_RULE } from "../core/generate.ts";
import { parse } from "../web/transfer.ts";
import { main } from "./why.ts";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "workout-why-")); });
afterEach(() => rmSync(dir, { recursive: true }));

type Doc = { id: string; kind: string; body: Record<string, unknown>; updatedAt: number; deleted: boolean };

/** Two cycles, `lacking` without a text in both; the second is the active one. */
function backup(lacking: string[]) {
  const cycles = [1, 2].map((updatedAt) =>
    (parse(windsurfCamp) as { docs: Doc[] }).docs.map((doc): Doc => {
      const { why, ...body } = doc.body;
      const bare = doc.kind === "prescription" && lacking.includes(body.exerciseId as string);
      return { ...doc, body: bare ? body : doc.body, updatedAt, deleted: false };
    }),
  );
  const [old, active] = cycles as [Doc[], Doc[]];
  const docs = [...old.filter(({ kind }) => kind === "cycle" || kind === "prescription"), ...active];
  return { docs, cycleId: active.find(({ kind }) => kind === "cycle")!.id };
}

function files(content: object) {
  const [input, out] = [join(dir, "backup.json"), join(dir, "why.json")];
  writeFileSync(input, JSON.stringify(content));
  return { input, out, run: (ask: Parameters<typeof main>[1]) => main([input, "--out", out], ask) };
}
const wrap = (docs: Doc[]) => ({ format: "workout-backup", version: 1, docs });
const text = (exerciseId: string, why = "Lats.") => ({ exerciseId, why });

test("asks for the missing texts of the active cycle only", async () => {
  const { docs, cycleId } = backup(["pull-up", "plank"]);
  const { out, run } = files(wrap(docs));
  const { ask, prompts } = fakeModel({ whys: [text("pull-up"), text("plank")] });
  expect(await run(ask)).toBe(`Wrote ${out}: 2 texts.`);
  expect(JSON.parse(readFileSync(out, "utf8"))).toEqual({ cycleId, whys: [text("pull-up"), text("plank")] });
  expect(prompts[0]).toContain(windsurfCamp.cycle.goal);
  expect(prompts[0]).toContain(WHY_RULE);
  expect(prompts[0]!.match(/^\{.*\}$/gm)).toEqual([
    '{"id":"pull-up","name":"Pull-up","pattern":"vertical-pull","slot":"strength","focus":"goal"}',
    '{"id":"plank","name":"Forearm plank","pattern":"anti-extension","slot":"core","focus":"health"}',
  ]);
});

test("a missing, unknown, duplicate or long text goes back to the model", async () => {
  const { run } = files(wrap(backup(["pull-up", "plank"]).docs));
  const { ask, prompts } = fakeModel(
    { whys: [text("pull-up"), text("squat")] },
    { whys: [text("pull-up"), text("pull-up"), text("plank", "x".repeat(201))] },
    { whys: [text("pull-up"), text("plank")] },
  );
  await run(ask);
  expect(prompts[1]).toContain('no text for "plank"');
  expect(prompts[1]).toContain('"squat" is not in the list');
  expect(prompts[2]).toContain('duplicate text for "pull-up"');
  expect(prompts[2]).toContain("whys[2].why");
});

test("skips a prescription whose exercise is missing", async () => {
  const { docs } = backup(["pull-up", "plank"]);
  const { ask, prompts } = fakeModel({ whys: [text("plank")] });
  await files(wrap(docs.filter(({ id }) => id !== "exercise:pull-up"))).run(ask);
  expect(prompts[0]).not.toContain('"id":"pull-up"');
});

test("with no text missing, makes no call and writes no file", async () => {
  const { docs } = backup([]);
  const { out, run } = files(wrap(docs));
  const { ask, prompts } = fakeModel();
  expect(await run(ask)).toBe("No text missing. Wrote no file.");
  expect(prompts).toEqual([]);
  expect(existsSync(out)).toBe(false);
});

test("refuses a cycle file, a backup without a live cycle and wrong arguments", async () => {
  const { ask, prompts } = fakeModel();
  await expect(files(windsurfCamp).run(ask)).rejects.toThrow("workout-backup");
  const { docs } = backup(["plank"]);
  await expect(files(wrap(docs.map((doc) => ({ ...doc, deleted: true })))).run(ask)).rejects.toThrow("holds no cycle");
  const { input } = files(wrap(docs));
  await expect(main([], ask)).rejects.toThrow("usage");
  await expect(main([input, "--out", input], ask)).rejects.toThrow("overwrite");
  expect(prompts).toEqual([]);
});

test("writes no file when every answer fails", async () => {
  const { out, run } = files(wrap(backup(["plank"]).docs));
  await expect(run(fakeModel({ whys: [] }).ask)).rejects.toThrow(/after 3 attempts[^]*no text for "plank"/);
  expect(existsSync(out)).toBe(false);
});
