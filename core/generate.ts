import { z } from "zod";
import { SECONDS_PER_REP, SETUP_SECONDS } from "./estimate.ts";
import { type Finding, lint } from "./lint.ts";
import { Cycle, CycleFile, Exercise, isMain, isTimed, Library, PATTERNS, PHASES, Prescription, Profile, SLOTS, Why } from "./schema.ts";

export const RETRIES = 2;

export const GenerateInput = z
  .object({
    profile: Profile,
    library: Library.default([]),
    goal: Cycle.shape.goal,
    minutesPerWeek: Cycle.shape.minutesPerWeek,
  })
  .superRefine(({ library }, ctx) => {
    const ids = new Set(library.map((e) => e.id));
    library.forEach(({ harderVariant }, i) => {
      if (harderVariant !== null && !ids.has(harderVariant)) {
        ctx.addIssue({
          code: "custom",
          path: ["library", i, "harderVariant"],
          message: `no exercise "${harderVariant}" in library`,
        });
      }
    });
  });
export type GenerateInput = z.infer<typeof GenerateInput>;

const Weight = z.number().positive();
const ProposalPhase = z.strictObject({
  slotWeights: z.strictObject({
    power: Weight,
    strength: Weight,
    accessory: Weight,
    core: Weight,
    conditioning: Weight,
  }),
});
const Count = z.int().positive();
const { exerciseId, slot, focus, anchor, priority, phases, sets, minSets, restSec } = Prescription.shape;

/** What the model writes. The user owns the omitted exercise fields. */
export const Proposal = z.strictObject({
  exercises: z.array(Exercise.omit({ videoUrl: true, favorite: true, ban: true })),
  phases: z.strictObject({ base: ProposalPhase, build: ProposalPhase, peak: ProposalPhase }),
  prescriptions: z.array(
    z.strictObject({ exerciseId, slot, focus, why: Why, anchor, priority, phases, sets, minSets, low: Count, high: Count, restSec }),
  ),
});
export type Proposal = z.infer<typeof Proposal>;

const UNSUPPORTED = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "maxItems"] as const;

/** Omits what structured output rejects: parse the output with `type` too. */
export function outputJsonSchema(type: z.ZodType): object {
  const { $schema, ...schema } = z.toJSONSchema(type, {
    target: "draft-7",
    override: ({ jsonSchema }) => {
      for (const keyword of UNSUPPORTED) delete jsonSchema[keyword];
    },
  });
  return schema;
}

export const proposalJsonSchema = () => outputJsonSchema(Proposal);

// 150, under the schema's 200: a slight overrun costs no retry.
export const WHY_RULE = `"why" tells the user what the exercise is for, in one or two sentences, at most 150 characters: the main muscles first, then how that serves the goal, or general health for focus "health". Purpose only: no dose, no schedule. Example for a windsurfing goal: "Lats and grip. Holds the boom on long runs."`;

export const DOSE_TERMS = `- "measure": "weight_duration" for timed work holding a load, such as loaded carries and weighted holds; "duration" for timed work without one.
- "low" and "high": the target range per set, in seconds for measures "duration" and "weight_duration", else in reps. Per side for "perSide" exercises.
- "minSets": sets when time is short. "restSec": rest after each set.`;

export const TIME_TERM = `- Time of one exercise in seconds: sets × (work + restSec) + ${SETUP_SECONDS}. work = reps × ${SECONDS_PER_REP}, or the seconds; doubled when "perSide".`;

export const LIBRARY_RULES = `- Never prescribe a banned exercise or add it again. Reason "hurts" also bars the same movement under another name.
- "exercises" holds new exercises only. Each needs an id and a name that no library or banned exercise has. Ids are kebab-case.`;

export const DOSE_LIMITS = `- Reps: 1–30. Seconds: 10–1200 in slot conditioning, 10–120 in every other slot. restSec: 0–300.`;

export const EXERCISE_RULES = `- Every new or prescribed exercise with measure "weight_reps" or "weight_duration" names exactly one equipment item with loads.
- "harderVariant" is null or the id of a new or library exercise.
- Each new exercise has setup text, at least 2 how-to steps, cues, mistakes, and a non-empty "videoQuery" for a YouTube search. Write no URL.`;

export function libraryText(library: Exercise[]): string {
  const usable = library
    .filter((e) => !e.ban)
    .map(({ id, name, pattern, measure, perSide, equipment, favorite }) =>
      JSON.stringify({ id, name, pattern, measure, perSide, equipment, favorite }),
    );
  const banned = library
    .filter((e) => e.ban)
    .map(({ id, name, ban }) => JSON.stringify({ id, name, reason: ban!.reason ?? "not given" }));
  return `# Library: exercises the user knows
${usable.join("\n") || "(empty)"}

# Banned exercises, with the user's reason
${banned.join("\n") || "(none)"}`;
}

export function buildPrompt({ profile, library, goal, minutesPerWeek }: GenerateInput): string {
  return `Design a personal training cycle for this user.

# Goal
${goal}

# Time
${minutesPerWeek} minutes per week for 12 weeks. Three equal phases: ${PHASES.join(", ")}.
An app picks each session of 15–120 minutes from your prescriptions for the current phase. It takes anchors first, then rotating exercises by priority × slot weight × days since last done.

# Profile
${JSON.stringify(profile)}
"loads" are the available weights in kg; an item with an empty list has none.

${libraryText(library)}

# Terms
- Slots: ${SLOTS.join(", ")}.
- Main exercise: any slot except warmup and cooldown. Rotating exercise: a main exercise with "anchor": false.
- Patterns: ${PATTERNS.join(", ")}.
${DOSE_TERMS}
- "slotWeights": emphasis of each main slot in the phase, above 0. Shift them across phases to suit the goal.
- "focus": "goal" for work specific to the goal, "health" for general health. Include both.
${TIME_TERM}

# Rules for the library
- Reuse library exercises where they fit: write only their prescription, never list them in "exercises".
- Prefer favorites that fit the goal. You may leave a favorite out.
${LIBRARY_RULES}
- Respect the profile's limitations and experience.

# Rules for the cycle
- 25–30 prescriptions, one per exercise; 12–15 of them rotating.
- Each phase has all 7 slots, and all 12 patterns among its main exercises. Warmups and cooldowns do not count toward patterns.
- Each phase has 4–6 main anchors, at least one of them with focus "health".
- Priority is an integer from 1 to 5. Rotating exercises use at least 3 distinct priorities; no priority is held by more than half of them.
- low ≤ high and minSets ≤ sets; all are positive integers. Each prescription names at least one phase.
- Each prescription has a "why", reused exercises included. ${WHY_RULE}
${DOSE_LIMITS}
- Time at the top of the range: a warmup at most 3 min at minSets, a cooldown at most 2 min at minSets, every exercise at most 25 min at sets.
- "equipment" lists names from the profile, spelled the same, for every new or prescribed exercise; empty for none.
${EXERCISE_RULES}`;
}

type Proposed = Pick<Proposal, "exercises"> & { prescriptions: Pick<Prescription, "exerciseId">[] };

/** Drops new exercises that no prescription or harder variant names. */
export function extendLibrary(library: Exercise[], { exercises, prescriptions }: Proposed): Exercise[] {
  const named = new Set([...prescriptions.map((p) => p.exerciseId), ...exercises.map((e) => e.harderVariant)]);
  const added = exercises
    .filter((e) => named.has(e.id))
    .map((e): Exercise => ({ ...e, videoUrl: null, favorite: false, ban: null }));
  return [...library, ...added];
}

export function toPrescription(
  library: Exercise[],
  source: Prescription["source"],
  { low, high, ...p }: Proposal["prescriptions"][number],
): Prescription {
  const exercise = library.find((e) => e.id === p.exerciseId);
  const range = exercise && isTimed(exercise.measure) ? "seconds" : "reps";
  return { ...p, [range]: [low, high], anchorByUser: false, source, replaces: null };
}

export function toCycleFile({ profile, library, goal, minutesPerWeek }: GenerateInput, proposal: Proposal): CycleFile {
  const { base, build, peak } = proposal.phases;
  const all = extendLibrary(library, proposal);
  return {
    profile,
    library: all,
    cycle: {
      goal,
      minutesPerWeek,
      totalMinutes: minutesPerWeek * 12,
      phases: [
        { name: "base", ...base },
        { name: "build", ...build },
        { name: "peak", ...peak },
      ],
      prescriptions: proposal.prescriptions.map((p) => toPrescription(all, "generated", p)),
    },
  };
}

/** PRD P4. Apart from `lint`: exercise requests may outgrow these counts. */
function checkCounts({ cycle: { prescriptions } }: CycleFile): Finding[] {
  const findings: Finding[] = [];
  const check = (item: string, count: number, min: number, max: number) => {
    if (count < min || count > max) {
      findings.push({ rule: "counts", item, message: `${count} ${item}, needs ${min}–${max}` });
    }
  };
  check("prescriptions", prescriptions.length, 25, 30);
  check("rotating exercises", prescriptions.filter((p) => isMain(p) && !p.anchor).length, 12, 15);
  return findings;
}

export const schemaFindings = ({ issues }: z.ZodError) =>
  issues.map(({ path, message }) => `${z.core.toDotPath(path)}: ${message}`);

export type Findings = { findings: string[] };
export type Generated = { file: CycleFile } | Findings;

function check(input: GenerateInput, output: unknown): Generated {
  const proposal = Proposal.safeParse(output);
  if (!proposal.success) return { findings: schemaFindings(proposal.error) };
  const file = CycleFile.safeParse(toCycleFile(input, proposal.data));
  if (!file.success) return { findings: schemaFindings(file.error) };
  const findings = [...lint(file.data, input.library), ...checkCounts(file.data)];
  if (findings.length) return { findings: findings.map((f) => `${f.rule}, ${f.item}: ${f.message}`) };
  return { file: file.data };
}

/** The model call. Resolves to undefined when the answer held no structured output. */
export type Ask = (prompt: string, schema: object) => Promise<unknown>;

/** Throws a `ZodError` on bad input, before any model call. */
export async function generate(rawInput: unknown, ask: Ask): Promise<Generated> {
  const input = GenerateInput.parse(rawInput);
  return askUntilValid(buildPrompt(input), proposalJsonSchema(), ask, (output) => check(input, output));
}

/** Retries with the findings; returns the last ones when every attempt fails. */
export async function askUntilValid<T extends object>(
  prompt: string,
  schema: object,
  ask: Ask,
  check: (output: unknown) => T | Findings,
): Promise<T | Findings> {
  let note = "";
  for (let attempt = 0; ; attempt++) {
    const output = await ask(prompt + note, schema);
    const result = output === undefined ? { findings: ["the answer held no structured output"] } : check(output);
    if (!("findings" in result) || attempt === RETRIES) return result;
    note = `\n\n${retryNote(result.findings, output)}`;
  }
}

function retryNote(findings: string[], output: unknown): string {
  const rejected = output === undefined ? "" : `\n\nThe rejected answer:\n${JSON.stringify(output)}`;
  return `# Your last answer failed these checks
${findings.map((f) => `- ${f}`).join("\n")}

Fix every one, keep the rest, and answer in full.${rejected}`;
}
