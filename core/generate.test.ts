import { describe, expect, test } from "vitest";
import { fakeModel } from "./fixtures/model.ts";
import { asNew, proposalOf } from "./fixtures/proposal.ts";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import { buildPrompt, generate, GenerateInput, type Proposal, proposalJsonSchema, toCycleFile, WHY_RULE } from "./generate.ts";
import { profileJsonSchema } from "./profile.ts";
import { requestJsonSchema } from "./request.ts";
import { CycleFile } from "./schema.ts";

const fixture = CycleFile.parse(windsurfCamp);
const { profile, library, cycle } = fixture;
const { goal, minutesPerWeek } = cycle;
const input = { profile, library, goal, minutesPerWeek };

const good = proposalOf([]);

function broken(change: (proposal: Proposal) => void) {
  const proposal = structuredClone(good);
  change(proposal);
  return proposal;
}

test.each([
  ["proposal", proposalJsonSchema],
  ["profile", profileJsonSchema],
  ["request", requestJsonSchema],
])("the %s JSON Schema uses only keywords the Messages API supports", (_name, jsonSchema) => {
  const allowed = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf", "pattern", "minItems"]);
  const visit = (schema: any) => {
    for (const key of Object.keys(schema)) expect(allowed).toContain(key);
    if (schema.type === "object") expect(schema.additionalProperties).toBe(false);
    if ("minItems" in schema) expect(schema.minItems).toBeLessThanOrEqual(1);
    if (schema.pattern) expect(schema.pattern).not.toMatch(/\(\?[=!<]/);
    Object.values(schema.properties ?? {}).forEach(visit);
    schema.anyOf?.forEach(visit);
    if (schema.items) visit(schema.items);
  };
  visit(jsonSchema());
});

test("the prompt carries goal, minutes, equipment, library, favorites and bans with reasons", () => {
  const marked = structuredClone(library);
  marked[0]!.favorite = true;
  marked[1]!.ban = { reason: "hurts", date: "2026-12-25" };
  marked[2]!.ban = { reason: null, date: "2026-12-25" };
  const prompt = buildPrompt(GenerateInput.parse({ ...input, library: marked, goal: "Climb a wall", minutesPerWeek: 77 }));
  expect(prompt).toContain("Climb a wall");
  expect(prompt).toContain("77 minutes per week");
  expect(prompt).toContain(JSON.stringify(profile));
  expect(prompt).toContain(WHY_RULE);
  expect(prompt).toContain('"weight_duration" for timed work holding a load');
  const lineOf = (id: string) => prompt.split("\n").filter((line) => line.includes(`"id":"${id}"`));
  expect(lineOf(marked[0]!.id)).toEqual([expect.stringContaining('"favorite":true')]);
  expect(lineOf(marked[1]!.id)).toEqual([expect.stringContaining('"reason":"hurts"')]);
  expect(lineOf(marked[2]!.id)).toEqual([expect.stringContaining('"reason":"not given"')]);
});

describe("toCycleFile", () => {
  test("rebuilds the fixture with its library reused", () => {
    expect(CycleFile.parse(toCycleFile(input, good))).toEqual(fixture);
  });

  test("rebuilds the fixture from new exercises alone", () => {
    expect(CycleFile.parse(toCycleFile({ ...input, library: [] }, proposalOf(library)))).toEqual(fixture);
  });

  test("drops a new exercise that nothing names", () => {
    const extra = (id: string) => ({ ...asNew(library[0]!), id, name: id, harderVariant: null });
    const [first, ...others] = library.map(asNew);
    const proposal = {
      ...good,
      exercises: [{ ...first!, harderVariant: "named" }, ...others, extra("named"), extra("unnamed")],
    };
    const ids = toCycleFile({ ...input, library: [] }, proposal).library.map((e) => e.id);
    expect(ids).toEqual([...library.map((e) => e.id), "named"]);
  });
});

describe("generate", () => {
  test("returns a valid first answer", async () => {
    const { ask, prompts } = fakeModel(good);
    expect(await generate(input, ask)).toEqual({ file: fixture });
    expect(prompts).toHaveLength(1);
  });

  test("defaults the library to empty and still runs the after-AI rules", async () => {
    const proposal = proposalOf(library);
    proposal.exercises[0]!.name = proposal.exercises[1]!.name;
    const result = await generate({ profile, goal, minutesPerWeek }, fakeModel(proposal).ask);
    expect(result).toEqual({ findings: expect.arrayContaining([expect.stringContaining("duplicate-name")]) });
  });

  test("a retry carries the findings and the rejected answer", async () => {
    const bad = broken((p) => { p.prescriptions[0]!.restSec = 301; });
    const { ask, prompts } = fakeModel(bad, good);
    expect(await generate(input, ask)).toEqual({ file: fixture });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain(prompts[0]);
    expect(prompts[1]).toContain("rest of 301 s exceeds 300 s");
    expect(prompts[1]).toContain(JSON.stringify(bad));
  });

  test("a prescription without a why goes back to the model", async () => {
    const { ask, prompts } = fakeModel(broken((p) => { delete (p.prescriptions[0] as { why?: string }).why; }), good);
    expect(await generate(input, ask)).toEqual({ file: fixture });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("- prescriptions[0].why: ");
  });

  test("fails with the last findings after 3 attempts", async () => {
    const { ask, prompts } = fakeModel(undefined, undefined, broken((p) => { p.prescriptions[0]!.restSec = 301; }));
    expect(await generate(input, ask)).toEqual({ findings: [expect.stringContaining("301")] });
    expect(prompts).toHaveLength(3);
    expect(prompts[1]).toContain("no structured output");
  });

  test.each<[string, unknown, RegExp]>([
    ["missing structured output", undefined, /no structured output/],
    ["a field outside the schema", { ...good, note: "hi" }, /note/],
    ["priority 6", broken((p) => { p.prescriptions[0]!.priority = 6; }), /prescriptions\[0\]\.priority/],
    ["an inverted range", broken((p) => { p.prescriptions[0]!.low = 29; }), /low end exceeds/],
    ["too few prescriptions", broken((p) => { p.prescriptions = p.prescriptions.slice(0, 24); }), /counts, prescriptions: 24/],
    ["too many rotating exercises", broken((p) => { p.prescriptions[4]!.anchor = false; }), /counts, rotating exercises: 16/],
  ])("rejects %s", async (_name, answer, reason) => {
    const result = await generate(input, fakeModel(answer).ask);
    expect(result).toEqual({ findings: expect.arrayContaining([expect.stringMatching(reason)]) });
  });

  test("rejects a banned exercise", async () => {
    const banned = structuredClone(library);
    banned[0]!.ban = { reason: "hurts", date: "2026-12-25" };
    const result = await generate({ ...input, library: banned }, fakeModel(good).ask);
    expect(result).toEqual({ findings: [`banned, ${library[0]!.id}: the user banned this exercise`] });
  });

  test.each<[string, object]>([
    ["profile", { profile: { ...profile, age: 0 } }],
    ["library", { library: [{ ...library[0], pattern: "jump" }] }],
    ["duplicate library id", { library: [library[0], library[0]] }],
    ["unknown harderVariant", { library: [{ ...library[0], harderVariant: "nope" }] }],
    ["blank goal", { goal: " " }],
    ["long goal", { goal: "x".repeat(501) }],
    ["zero minutes", { minutesPerWeek: 0 }],
    ["minutes not a number", { minutesPerWeek: Number.NaN }],
  ])("bad input makes no call: %s", async (_name, change) => {
    const { ask, prompts } = fakeModel(good);
    await expect(generate({ ...input, ...change }, ask)).rejects.toThrow();
    expect(prompts).toEqual([]);
  });
});
