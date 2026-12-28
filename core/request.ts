import { z } from "zod";
import {
  type Ask, askUntilValid, DOSE_LIMITS, DOSE_TERMS, EXERCISE_RULES, extendLibrary, type Findings, LIBRARY_RULES,
  libraryText, outputJsonSchema, Proposal, schemaFindings, TIME_TERM, toPrescription, WHY_RULE,
} from "./generate.ts";
import { type Finding, lint } from "./lint.ts";
import {
  CycleFile, type Exercise, isMain, PATTERNS, type Phase, PHASES, type Prescription, Profile, SLOTS, Text,
} from "./schema.ts";

const MAX_ADDITIONS = 5;
/** PRD E6. */
const PRIORITY = 4;

const MainSlot = z.enum(SLOTS).exclude(["warmup", "cooldown"]);

const RequestReply = z
  .strictObject({
    notes: z.array(Text),
    equipment: Profile.shape.equipment,
    exercises: Proposal.shape.exercises,
    prescriptions: z.array(
      Proposal.shape.prescriptions.element.omit({ anchor: true, priority: true, phases: true }).extend({ slot: MainSlot }),
    ),
  })
  .refine(({ notes, prescriptions }) => notes.length || prescriptions.length, {
    path: ["notes"],
    error: "without prescriptions, needs a note that says why",
  });

export const requestJsonSchema = () => outputJsonSchema(RequestReply);

/** `file`: the active cycle with the user's whole library. `phase`: the current one. */
export type RequestInput = { text: string; file: CycleFile; phase: Phase["name"] };

/** Only what the request adds. No prescriptions: `notes` say why. */
export type Additions = {
  notes: string[];
  equipment: Profile["equipment"];
  exercises: Exercise[];
  prescriptions: Prescription[];
};

const buildRequestPrompt = ({ text, file: { profile, library, cycle } }: RequestInput, max: number) =>
  `Add exercises to this user's training cycle, as they ask.

# The user's request
${text}

# Goal of the cycle
${cycle.goal}

# Profile
${JSON.stringify(profile)}
"loads" are the available weights in kg; an item with an empty list has none.

${libraryText(library)}

# Exercises in the cycle
${cycle.prescriptions
  .map(({ exerciseId, slot, focus, sets, minSets, reps, seconds, restSec }) =>
    JSON.stringify({ exerciseId, slot, focus, sets, minSets, reps, seconds, restSec }),
  )
  .join("\n")}

# Terms
- Slots: ${MainSlot.options.join(", ")}.
- Patterns: ${PATTERNS.join(", ")}.
${DOSE_TERMS}
- "focus": "goal" for work specific to the goal, "health" for general health.
${TIME_TERM}

# What to add
- "prescriptions" holds one entry per exercise you add, at most ${max}. The number the user asks for; without one, 1 for a named exercise, 1 to 3 for a need.
- Never add an exercise that is in the cycle. No warmup, no cooldown.
- Where a library exercise fits, reuse it: write only its prescription, never list it in "exercises".
${LIBRARY_RULES}
- Respect the profile's limitations and experience.
- Every added exercise must be doable with the profile's equipment plus your "equipment" entries.

# Equipment
- "equipment" at the top level holds only things the request says the user has and the profile lacks. Never add one because an exercise needs it.
- "name" is short, unique and lowercase. "note" holds what a coach must know beyond the name, or null.
- "loads": every weight in kg the request gives, ascending. Convert lb to kg, rounded to 0.1 kg. Never invent a load. Items that take no load, such as a mat, get [].
- The request names an item that takes loads, but not its weights: leave out the item and its exercises, and say so in "notes".
- Profile items stay as they are: new weights for one go in "notes", as not added.

# Notes
- "notes" says what you did not add and why, one short sentence each: the exercise is in the cycle, it is banned, the user does not own the equipment, the request gives no weights, or the limit of ${max}. Name the exercise or item. Everything added: [].
- Ask no questions. Offer no substitute for a named exercise you cannot add.
- Nothing to add: "prescriptions", "exercises" and "equipment" are empty, and "notes" says why.

# Rules for each addition
- low ≤ high and minSets ≤ sets; all are positive integers.
- Each prescription has a "why", reused exercises included. ${WHY_RULE}
${DOSE_LIMITS}
- Time at the top of the range: at most 25 min at sets.
- An exercise's "equipment" lists names from the profile or from your "equipment", spelled the same; empty for none.
${EXERCISE_RULES}`;

/** How many priority-4 exercises fit until they pass half of the rotating ones, which lint rejects. */
function roomIn({ cycle }: CycleFile): number {
  const rotating = cycle.prescriptions.filter((p) => isMain(p) && !p.anchor);
  const held = rotating.filter((p) => p.priority === PRIORITY).length;
  const room = rotating.length - 2 * held;
  if (room > 0) return room;
  throw new Error(
    `No room in the cycle: ${held} of ${rotating.length} rotating exercises have priority ${PRIORITY}, which additions get too. At most half may.`,
  );
}

function check({ file, phase }: RequestInput, max: number, output: unknown): Additions | Findings {
  const reply = RequestReply.safeParse(output);
  if (!reply.success) return { findings: schemaFindings(reply.error) };
  const { notes, equipment, exercises, prescriptions } = reply.data;
  const { profile, library, cycle } = file;

  const held = new Set(cycle.prescriptions.map((p) => p.exerciseId));
  const findings = prescriptions
    .filter((p) => held.has(p.exerciseId))
    .map((p) => `"${p.exerciseId}" is in the cycle already`);
  const owned = new Set(profile.equipment.map(({ name }) => name.toLowerCase()));
  for (const { name } of equipment) {
    if (owned.has(name.toLowerCase())) findings.push(`equipment "${name}" is in the profile already`);
  }
  if (prescriptions.length > max) findings.push(`${prescriptions.length} prescriptions, at most ${max} allowed`);
  if (findings.length) return { findings };

  const all = extendLibrary(library, { exercises, prescriptions });
  const phases = PHASES.slice(PHASES.indexOf(phase));
  const added = prescriptions.map((p) =>
    toPrescription(all, "requested", { ...p, anchor: false, priority: PRIORITY, phases }),
  );
  const merged = CycleFile.safeParse({
    profile: { ...profile, equipment: [...profile.equipment, ...equipment] },
    library: all,
    cycle: { ...cycle, prescriptions: [...cycle.prescriptions, ...added] },
  });
  if (!merged.success) return { findings: schemaFindings(merged.error) };

  const keyOf = ({ rule, item }: Finding) => `${rule}, ${item}`;
  const known = new Set(lint(file, library).map(keyOf));
  const caused = lint(merged.data, library).filter((f) => !known.has(keyOf(f)));
  if (caused.length) return { findings: caused.map((f) => `${keyOf(f)}: ${f.message}`) };
  return {
    notes,
    equipment,
    exercises: merged.data.library.slice(library.length),
    prescriptions: merged.data.cycle.prescriptions.slice(cycle.prescriptions.length),
  };
}

/** Throws before the model call when the cycle has no room. */
export async function requestExercises(input: RequestInput, ask: Ask): Promise<Additions | Findings> {
  const max = Math.min(MAX_ADDITIONS, roomIn(input.file));
  return askUntilValid(buildRequestPrompt(input, max), requestJsonSchema(), ask, (output) => check(input, max, output));
}
