import { expect, test } from "vitest";
import { fakeModel } from "./fixtures/model.ts";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import { convertProfile } from "./profile.ts";

const { profile } = windsurfCamp;
const good = { questions: [], profile, assumptions: ["Each handle weighs 2 kg."] };
const questions = { questions: ["How old are you?"], profile: null, assumptions: [] };

test("returns the profile with its assumptions, from a prompt that ends with the user's words", async () => {
  const { ask, prompts } = fakeModel(good);
  expect(await convertProfile("I'm 45, a mat", ask)).toEqual({ profile, assumptions: good.assumptions });
  expect(prompts).toEqual([expect.stringMatching(/I'm 45, a mat$/)]);
});

test("returns questions without a retry", async () => {
  const { ask, prompts } = fakeModel(questions);
  expect(await convertProfile("a mat", ask)).toEqual({ questions: questions.questions });
  expect(prompts).toHaveLength(1);
});

test("a retry carries the findings and the rejected answer", async () => {
  const bad = { ...good, profile: { ...profile, age: 0 } };
  const { ask, prompts } = fakeModel(bad, good);
  expect(await convertProfile("a mat", ask)).toEqual({ profile, assumptions: good.assumptions });
  expect(prompts[1]).toContain("- profile.age: ");
  expect(prompts[1]).toContain(JSON.stringify(bad));
});

test.each<[string, unknown, RegExp]>([
  ["missing structured output", undefined, /no structured output/],
  ["questions with a profile", { ...good, questions: ["How old are you?"] }, /either questions or a profile/],
  ["neither questions nor a profile", { ...good, profile: null }, /either questions or a profile/],
  ["6 questions", { ...questions, questions: Array(6).fill("How old are you?") }, /^questions: /],
  ["duplicate equipment", { ...good, profile: { ...profile, equipment: [profile.equipment[0], profile.equipment[0]] } }, /duplicate equipment name "bands"/],
])("rejects %s after 3 attempts", async (_name, answer, reason) => {
  const { ask, prompts } = fakeModel(answer);
  expect(await convertProfile("a mat", ask)).toEqual({ findings: [expect.stringMatching(reason)] });
  expect(prompts).toHaveLength(3);
});
