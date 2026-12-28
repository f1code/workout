// node server/request.ts <backup.json> "<request>" [--out backup-with-additions.json]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Ask } from "../core/generate.ts";
import { phaseAt } from "../core/picker.ts";
import { type Additions, requestExercises } from "../core/request.ts";
import { CycleFile, type Exercise, isTimed, type Prescription, type Profile, rangeOf } from "../core/schema.ts";
import { libraryOf, liveCycle, positionIn, prescriptionsOf } from "../web/session.ts";
import { stamp, type StoredDoc } from "../web/store.ts";
import { Backup, itemChanges, toBackup } from "../web/transfer.ts";
import { noValid, runCommand } from "./generate.ts";

const list = (title: string, items: string[]) => (items.length ? [`  ${title}:`, ...items.map((item) => `  - ${item}`)] : []);

function describeExercise({ id, pattern, measure, perSide, equipment, harderVariant, howTo, videoQuery }: Exercise): string[] {
  return [
    `  New exercise ${id}: ${pattern}, ${measure}${perSide ? ", per side" : ""}, ${equipment.join(" + ") || "no equipment"}`,
    ...(harderVariant ? [`  Harder variant: ${harderVariant}`] : []),
    `  Setup: ${howTo.setup}`,
    ...list("Steps", howTo.steps),
    ...list("Cues", howTo.cues),
    ...list("Mistakes", howTo.mistakes),
    `  Video search: ${videoQuery}`,
  ];
}

function describe({ notes, equipment, exercises, prescriptions }: Additions, library: Exercise[]): string[] {
  const all = new Map([...library, ...exercises].map((e) => [e.id, e]));
  const dose = (p: Prescription, { measure, perSide }: Exercise) =>
    `${p.sets} sets (at least ${p.minSets}) of ${rangeOf(p).join("–")} ${isTimed(measure) ? "s" : "reps"}${perSide ? " each side" : ""}, ${p.restSec} s rest`;
  return [
    ...notes.map((note) => `Note: ${note}`),
    ...equipment.map(
      ({ name, note, loads }) =>
        `Equipment: ${name}, ${loads.length ? `${loads.join(", ")} kg` : "no loads"}${note ? ` (${note})` : ""}`,
    ),
    ...prescriptions.flatMap((p) => {
      const exercise = all.get(p.exerciseId)!;
      return [
        "",
        `${exercise.name}: ${p.slot}, ${dose(p, exercise)}`,
        `  Focus ${p.focus}, phases ${p.phases.join(", ")}. ${p.why}`,
        ...(exercises.includes(exercise) ? describeExercise(exercise) : [`  From the library: ${exercise.id}`]),
      ];
    }),
    ...exercises
      .filter(({ id }) => !prescriptions.some((p) => p.exerciseId === id))
      .flatMap((exercise) => ["", `${exercise.name}: only a harder variant, not in the cycle`, ...describeExercise(exercise)]),
  ];
}

function addedDocs(
  { equipment, exercises, prescriptions }: Additions,
  cycleId: string,
  profile: Profile,
  docs: StoredDoc[],
): StoredDoc[] {
  const changes = itemChanges(cycleId, exercises, prescriptions);
  if (equipment.length) {
    changes.push({ id: "profile", kind: "profile", body: { ...profile, equipment: [...profile.equipment, ...equipment] } });
  }
  // A deleted doc can hold an added id.
  const old = new Map(docs.map((doc) => [doc.id, doc]));
  return changes.map(
    (change) => ({ ...change, updatedAt: stamp(old.get(change.id)), deleted: false, unsent: false }) as StoredDoc,
  );
}

/** Returns the lines to print. */
export async function main(argv: string[], ask: Ask): Promise<string> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { out: { type: "string", default: "backup-with-additions.json" } },
  });
  const [backupPath, text, ...rest] = positionals;
  if (backupPath === undefined || !text?.trim() || rest.length) {
    throw new Error('usage: node server/request.ts <backup.json> "<request>" [--out backup-with-additions.json]');
  }
  if (existsSync(values.out)) throw new Error(`${values.out} exists: delete it or pass another --out.`);

  const docs = Backup.parse(JSON.parse(readFileSync(backupPath, "utf8"))).docs.map((doc): StoredDoc => ({ ...doc, unsent: false }));
  const live = docs.filter((doc) => !doc.deleted);
  // `Backup` requires a live cycle.
  const cycle = liveCycle(docs)!;
  const profile = live.find((doc) => doc.kind === "profile")?.body;
  if (!profile) throw new Error(`${backupPath} holds no profile.`);
  const library = libraryOf(live);
  const ids = new Set(library.map(({ id }) => id));
  const prescriptions = prescriptionsOf(docs, cycle.id).filter(({ exerciseId }) => ids.has(exerciseId));
  const file = CycleFile.parse({ profile, library, cycle: { ...cycle.body, prescriptions } });
  const phase = phaseAt(cycle.body, positionIn(docs, cycle.id)).name;

  const result = await requestExercises({ text, file, phase }, ask);
  if ("findings" in result) throw noValid("additions", result.findings);
  if (!result.prescriptions.length) {
    throw new Error([...result.notes.map((note) => `Note: ${note}`), "Nothing added. No file written."].join("\n"));
  }

  const added = addedDocs(result, cycle.id, profile, docs);
  const replaced = new Set(added.map(({ id }) => id));
  const backup = toBackup([...added, ...docs.filter(({ id }) => !replaced.has(id))]);
  writeFileSync(values.out, `${backup}\n`, { flag: "wx" });
  const count = result.prescriptions.length;
  return [
    ...describe(result, library),
    "",
    `Wrote ${values.out}: ${count} ${count === 1 ? "addition" : "additions"}. Review them, then import the file in the app.`,
  ].join("\n");
}

if (import.meta.main) await runCommand(main);
