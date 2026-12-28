import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeModel } from "../core/fixtures/model.ts";
import { asNew } from "../core/fixtures/proposal.ts";
import windsurfCamp from "../core/fixtures/windsurf-camp.json" with { type: "json" };
import { pick } from "../core/picker.ts";
import { CycleFile } from "../core/schema.ts";
import { liveCycle, pickInput } from "../web/session.ts";
import type { Doc, StoredDoc } from "../web/store.ts";
import { Backup, parse, toBackup } from "../web/transfer.ts";
import { main } from "./request.ts";

const NOW = 1_800_000_000_000;
const { library } = CycleFile.parse(windsurfCamp);

let dir: string;
let input: string;
let out: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "workout-request-"));
  input = join(dir, "backup.json");
  out = join(dir, "out.json");
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true });
});

const parsed = parse(windsurfCamp);
if ("problems" in parsed) throw new Error(JSON.stringify(parsed.problems));
const camp = parsed.docs.map((doc) => ({ ...doc, updatedAt: 5, deleted: false, unsent: false }) as StoredDoc);
const cycleId = liveCycle(camp)!.id;
const idOf = (exerciseId: string) => `${cycleId.replace("cycle:", "prescription:")}:${exerciseId}`;

const finished = (trainedMinutes: number) =>
  ({
    id: `session:${crypto.randomUUID()}`,
    kind: "session",
    updatedAt: 6,
    deleted: false,
    unsent: false,
    body: {
      startedAt: 1,
      finishedAt: 2,
      pick: { state: { cycleId, cyclePosition: 0, minutes: 30 }, now: 1, seed: 1, pickerVersion: 1 },
      exercises: [{ exerciseId: "pull-up", slot: "strength", anchor: true, sets: 1, target: 5, restSec: 90, log: [null] }],
      removed: [],
      trainedMinutes,
    },
  }) as StoredDoc;

const swing = {
  ...asNew(library[0]!), id: "swing", name: "Swing", measure: "weight_reps", equipment: ["kettlebell"], harderVariant: null,
};
const prescription = {
  exerciseId: "swing", slot: "power", focus: "goal", why: "Hips.", sets: 3, minSets: 2, low: 8, high: 12, restSec: 60,
};
const kettlebell = { name: "kettlebell", note: null, loads: [12, 16] };
const reply = { notes: ["Row is in the cycle."], equipment: [kettlebell], exercises: [swing], prescriptions: [prescription] };

const run = (docs: StoredDoc[], answer: unknown = reply) => {
  writeFileSync(input, toBackup(docs));
  return main([input, "add a swing", "--out", out], fakeModel(answer).ask);
};
const written = (): Doc[] => Backup.parse(JSON.parse(readFileSync(out, "utf8"))).docs;

test("writes the backup with the additions first and every other doc unchanged", async () => {
  // 600 of 1620 min: build.
  const docs = [...camp, finished(600)];
  const printed = await run(docs);
  const added = written().slice(0, 3);
  expect(added).toMatchObject([
    { id: "exercise:swing", updatedAt: NOW, deleted: false, body: { favorite: false, ban: null } },
    { id: idOf("swing"), updatedAt: NOW, body: { source: "requested", phases: ["build", "peak"], reps: [8, 12] } },
    { id: "profile", updatedAt: NOW },
  ]);
  const profile = camp.find(({ kind }) => kind === "profile")!;
  expect(added[2]!.body).toEqual({
    ...profile.body,
    equipment: [...(profile.body as CycleFile["profile"]).equipment, kettlebell],
  });
  const others = docs.filter(({ id }) => id !== "profile").map(({ unsent, ...doc }) => doc);
  expect(written().slice(3)).toEqual(others);
  for (const text of ["Note: Row is in the cycle.", "Equipment: kettlebell, 12, 16 kg", "Swing: power, 3 sets (at least 2) of 8–12 reps", "Hips.", swing.howTo.steps[0]!, `Video search: ${swing.videoQuery}`]) {
    expect(printed).toContain(text);
  }
});

test("an added doc is later than the one it replaces, even a deleted one", async () => {
  const dead = camp.find(({ id }) => id === idOf("pull-up"))!;
  const old = { ...dead, id: idOf("swing"), body: { ...dead.body, exerciseId: "swing" }, updatedAt: NOW + 7, deleted: true } as StoredDoc;
  await run([...camp, old]);
  expect(written().filter(({ id }) => id === old.id)).toMatchObject([{ updatedAt: NOW + 8, deleted: false }]);
});

test("a prescription without its exercise does not stop the request", async () => {
  await run(camp.filter(({ id }) => id !== "exercise:pull-up"));
  expect(written().map(({ id }) => id)).toContain(idOf("pull-up"));
});

test("the next session holds the addition whatever the seed", async () => {
  await run(camp);
  const docs = written().map((doc): StoredDoc => ({ ...doc, unsent: false }));
  const picks = (docs: StoredDoc[]) =>
    Array.from({ length: 20 }, (_, seed) =>
      pick({ ...pickInput(docs, liveCycle(docs)!, { now: NOW, seed }), minutes: 30 }).exercises.some((e) => e.exerciseId === "swing"),
    );
  expect(picks(docs)).not.toContain(false);
  const generated = docs.map((doc) =>
    doc.id === idOf("swing") ? ({ ...doc, body: { ...doc.body, source: "generated" } } as StoredDoc) : doc,
  );
  expect(picks(generated), "the source makes the difference").toContain(false);
});

test("prints an exercise added only as a harder variant", async () => {
  const exercises = [{ ...swing, harderVariant: "snatch" }, { ...swing, id: "snatch", name: "Snatch" }];
  const printed = await run(camp, { ...reply, exercises });
  expect(printed).toContain("Harder variant: snatch");
  expect(printed).toContain("Snatch: only a harder variant, not in the cycle");
  expect(written().filter(({ id }) => id.endsWith("snatch"))).toMatchObject([{ id: "exercise:snatch" }]);
});

test("nothing to add: prints the notes and writes no file", async () => {
  const notes = ["Give the weights of the kettlebells."];
  await expect(run(camp, { notes, equipment: [], exercises: [], prescriptions: [] })).rejects.toThrow(
    /Note: Give the weights[^]*No file written/,
  );
  expect(existsSync(out)).toBe(false);
});

test("failed checks write no file", async () => {
  await expect(run(camp, { ...reply, equipment: [] })).rejects.toThrow(/after 3 attempts[^]*not in the profile/);
  expect(existsSync(out)).toBe(false);
});

test("bad arguments, an existing output and a backup without a profile or with a broken cycle make no call", async () => {
  const ask = vi.fn();
  writeFileSync(input, toBackup(camp.filter(({ kind }) => kind !== "profile")));
  await expect(main([input], ask)).rejects.toThrow("usage");
  await expect(main([input, " "], ask)).rejects.toThrow("usage");
  await expect(main([input, "a", "b"], ask)).rejects.toThrow("usage");
  await expect(main([input, "a", "--out", input], ask)).rejects.toThrow("exists");
  await expect(main([input, "a", "--out", out], ask)).rejects.toThrow("no profile");
  const timedReps = camp.map((doc) =>
    doc.id === "exercise:pull-up" ? ({ ...doc, body: { ...doc.body, measure: "duration" } } as StoredDoc) : doc,
  );
  writeFileSync(input, toBackup(timedReps));
  await expect(main([input, "a", "--out", out], ask)).rejects.toThrow("takes no reps");
  expect(ask).not.toHaveBeenCalled();
});
