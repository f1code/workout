import { expect, test } from "vitest";
import { fakeModel } from "./fixtures/model.ts";
import { asNew } from "./fixtures/proposal.ts";
import windsurfCamp from "./fixtures/windsurf-camp.json" with { type: "json" };
import { lint } from "./lint.ts";
import { type RequestInput, requestExercises } from "./request.ts";
import { CycleFile } from "./schema.ts";

const fixture = CycleFile.parse(windsurfCamp);
const input: RequestInput = { text: "add a dead bug", file: fixture, phase: "build" };

const deadBug = { ...asNew(fixture.library[0]!), id: "dead-bug", name: "Dead bug", measure: "reps", equipment: [], harderVariant: null };
const dose = { slot: "core", focus: "health", why: "Deep abs.", sets: 3, minSets: 2, low: 8, high: 12, restSec: 45 };
const prescribe = (exerciseId: string, over: object = {}) => ({ exerciseId, ...dose, ...over });
const reply = (over: object = {}) => ({
  notes: [], equipment: [], exercises: [deadBug], prescriptions: [prescribe("dead-bug")], ...over,
});

function changed(change: (file: CycleFile) => void): RequestInput {
  const file = structuredClone(fixture);
  change(file);
  return { ...input, file };
}

test("the prompt carries request, goal, profile, cycle, favorites and bans with reasons", async () => {
  const marked = changed(({ library }) => {
    library[0]!.favorite = true;
    library[1]!.ban = { reason: "hurts", date: "2026-12-25" };
  });
  const { ask, prompts } = fakeModel(reply());
  await requestExercises(marked, ask);
  const { profile, cycle, library } = marked.file;
  for (const text of [input.text, cycle.goal, JSON.stringify(profile), `"exerciseId":"${cycle.prescriptions[5]!.exerciseId}"`]) {
    expect(prompts[0]).toContain(text);
  }
  const lineOf = (id: string) => prompts[0]!.split("\n").find((line) => line.startsWith(`{"id":"${id}"`));
  expect(lineOf(library[0]!.id)).toContain('"favorite":true');
  expect(lineOf(library[1]!.id)).toContain('"reason":"hurts"');
});

test("code sets the role; new exercises get no user marks", async () => {
  const { low, high, ...kept } = dose;
  expect(await requestExercises(input, fakeModel(reply()).ask)).toEqual({
    notes: [],
    equipment: [],
    exercises: [{ ...deadBug, videoUrl: null, favorite: false, ban: null }],
    prescriptions: [
      {
        ...kept, exerciseId: "dead-bug", reps: [low, high], anchor: false, anchorByUser: false, priority: 4,
        phases: ["build", "peak"], source: "requested", replaces: null,
      },
    ],
  });
});

test("a timed exercise gets seconds, and a new exercise nothing names is dropped", async () => {
  const exercises = [{ ...deadBug, measure: "duration" }, { ...deadBug, id: "spare", name: "Spare" }];
  const prescriptions = [prescribe("dead-bug", { low: 20, high: 40 })];
  expect(await requestExercises(input, fakeModel(reply({ exercises, prescriptions })).ask)).toMatchObject({
    exercises: [{ id: "dead-bug" }],
    prescriptions: [{ seconds: [20, 40] }],
  });
});

test("a library exercise outside the cycle needs only a prescription", async () => {
  const outside = changed((file) => void file.library.push({ ...deadBug, videoUrl: null, favorite: true, ban: null } as never));
  const result = await requestExercises(outside, fakeModel(reply({ exercises: [] })).ask);
  expect(result).toMatchObject({ exercises: [], prescriptions: [{ exerciseId: "dead-bug" }] });
});

test("new equipment serves the additions", async () => {
  const swing = { ...deadBug, id: "swing", name: "Swing", measure: "weight_reps", equipment: ["kettlebell"] };
  const added = { exercises: [swing], prescriptions: [prescribe("swing")] };
  const equipment = [{ name: "kettlebell", note: null, loads: [12, 16] }];
  expect(await requestExercises(input, fakeModel(reply({ ...added, equipment })).ask)).toMatchObject({ equipment });
  expect(await requestExercises(input, fakeModel(reply(added)).ask)).toEqual({
    findings: expect.arrayContaining([expect.stringContaining('"kettlebell" is not in the profile')]),
  });
});

const inCycle = fixture.cycle.prescriptions[0]!.exerciseId;
const many = Array.from({ length: 6 }, (_, i) => `bug-${i}`);

test.each<[string, object, RegExp]>([
  ["an exercise in the cycle", { exercises: [], prescriptions: [prescribe(inCycle)] }, /in the cycle already/],
  ["a warmup", { prescriptions: [prescribe("dead-bug", { slot: "warmup" })] }, /prescriptions\[0\]\.slot/],
  ["a role the model sets", { prescriptions: [prescribe("dead-bug", { anchor: true })] }, /anchor/],
  ["an unknown exercise", { exercises: [] }, /no exercise "dead-bug"/],
  ["a dose lint rejects", { prescriptions: [prescribe("dead-bug", { restSec: 301 })] }, /rest of 301 s/],
  ["a library name again", { exercises: [{ ...deadBug, name: fixture.library[2]!.name }] }, /duplicate-name/],
  ["equipment the profile has", { equipment: [{ name: "Bands", note: null, loads: [] }] }, /"Bands" is in the profile already/],
  ["neither additions nor notes", { exercises: [], prescriptions: [] }, /needs a note/],
  [
    "six additions",
    { exercises: many.map((id) => ({ ...deadBug, id, name: id })), prescriptions: many.map((id) => prescribe(id)) },
    /6 prescriptions, at most 5/,
  ],
])("rejects %s after 3 attempts", async (_name, over, reason) => {
  const { ask, prompts } = fakeModel(reply(over));
  expect(await requestExercises(input, ask)).toEqual({ findings: expect.arrayContaining([expect.stringMatching(reason)]) });
  expect(prompts).toHaveLength(3);
});

test("rejects a banned exercise, then takes the corrected answer", async () => {
  const banned = changed(({ library }) => {
    library.push({ ...deadBug, videoUrl: null, favorite: false, ban: { reason: "hurts", date: "2026-12-25" } } as never);
  });
  const notes = ["Dead bug is banned."];
  const { ask, prompts } = fakeModel(reply({ exercises: [] }), reply({ notes, exercises: [], prescriptions: [] }));
  expect(await requestExercises(banned, ask)).toEqual({ notes, equipment: [], exercises: [], prescriptions: [] });
  expect(prompts[1]).toContain("the user banned this exercise");
});

test("findings the cycle had before do not count", async () => {
  const old = changed(({ library }) => {
    library.find(({ id }) => id === inCycle)!.ban = { reason: "hurts", date: "2026-12-25" };
  });
  expect(lint(old.file, old.file.library)).not.toEqual([]);
  expect(await requestExercises(old, fakeModel(reply()).ask)).toMatchObject({ prescriptions: [{ exerciseId: "dead-bug" }] });
});

const withPriority4 = (count: number) =>
  changed(({ cycle }) => {
    const rotating = cycle.prescriptions.filter((p) => !p.anchor && p.slot !== "warmup" && p.slot !== "cooldown");
    expect(rotating).toHaveLength(15);
    rotating.forEach((p, i) => { p.priority = i < count ? 4 : (i % 3) + 1; });
  });

test("the room at priority 4 limits the additions", async () => {
  const two = ["bug-0", "bug-1"];
  const over = { exercises: two.map((id) => ({ ...deadBug, id, name: id })), prescriptions: two.map((id) => prescribe(id)) };
  const { ask, prompts } = fakeModel(reply(over), reply());
  expect(await requestExercises(withPriority4(7), ask)).toMatchObject({ prescriptions: [{ exerciseId: "dead-bug" }] });
  expect(prompts[0]).toContain("at most 1.");
  expect(prompts[1]).toContain("2 prescriptions, at most 1 allowed");
});

test("without room it asks nothing", async () => {
  const { ask, prompts } = fakeModel(reply());
  await expect(requestExercises(withPriority4(8), ask)).rejects.toThrow("8 of 15 rotating exercises have priority 4");
  expect(prompts).toEqual([]);
});
