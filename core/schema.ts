import { z } from "zod";

export const PATTERNS = [
  "squat",
  "hinge",
  "lunge",
  "horizontal-push",
  "vertical-push",
  "horizontal-pull",
  "vertical-pull",
  "carry",
  "anti-extension",
  "anti-rotation",
  "rotation",
  "locomotion",
] as const;

export const SLOTS = [
  "warmup",
  "power",
  "strength",
  "accessory",
  "core",
  "conditioning",
  "cooldown",
] as const;

export const MEASURES = ["weight_reps", "reps", "duration", "weight_duration"] as const;
type Measure = (typeof MEASURES)[number];
/** Its values are seconds, not reps. */
export const isTimed = (measure: Measure) => measure === "duration" || measure === "weight_duration";
export const isWeighted = (measure: Measure) => measure === "weight_reps" || measure === "weight_duration";

export const PHASES = ["base", "build", "peak"] as const;

export const Text = z.string().trim().min(1);
export const Why = Text.max(200);
const Id = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be kebab-case");
const Count = z.int().positive();

export const unique =
  <K extends string>(key: K, what: string) =>
  (items: Record<K, string>[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    items.forEach((item, i) => {
      const value = item[key];
      if (seen.has(value)) ctx.addIssue({ code: "custom", path: [i, key], message: `duplicate ${what} "${value}"` });
      seen.add(value);
    });
  };

const Range = z
  .tuple([Count, Count])
  .refine(([lo, hi]) => lo <= hi, "low end exceeds high end");

export const Profile = z.strictObject({
  equipment: z
    .array(
      z.strictObject({
        name: Text,
        note: z.string().nullable(),
        loads: z
          .array(z.number().positive())
          .refine(
            (loads) => loads.every((kg, i) => i === 0 || kg > loads[i - 1]!),
            "loads must ascend",
          ),
      }),
    )
    .superRefine(unique("name", "equipment name")),
  experience: z.enum(["beginner", "intermediate", "advanced"]),
  age: Count,
  limitations: z.string(),
});
export type Profile = z.infer<typeof Profile>;

export const Exercise = z.strictObject({
  id: Id,
  name: Text,
  pattern: z.enum(PATTERNS),
  measure: z.enum(MEASURES),
  perSide: z.boolean(),
  equipment: z.array(Text),
  harderVariant: Id.nullable(),
  howTo: z.strictObject({
    setup: z.string(),
    steps: z.array(Text),
    cues: z.array(Text),
    mistakes: z.array(Text),
  }),
  videoQuery: z.string(),
  videoUrl: z.url({ protocol: /^https?$/ }).nullable(),
  favorite: z.boolean(),
  ban: z
    .strictObject({
      reason: z
        .enum(["hurts", "dislike", "no equipment", "too hard", "boring"])
        .nullable(),
      date: z.iso.date(),
    })
    .nullable(),
});
export type Exercise = z.infer<typeof Exercise>;

export const Library = z.array(Exercise).superRefine(unique("id", "exercise id"));

export const Prescription = z
  .strictObject({
    exerciseId: Id,
    slot: z.enum(SLOTS),
    focus: z.enum(["goal", "health"]),
    /** What it trains and how that serves the goal. Optional: older cycles lack it. */
    why: Why.optional(),
    anchor: z.boolean(),
    anchorByUser: z.boolean(),
    priority: z.int().min(1).max(5),
    phases: z.array(z.enum(PHASES)).min(1),
    sets: Count,
    minSets: Count,
    reps: Range.optional(),
    seconds: Range.optional(),
    restSec: z.int().nonnegative(),
    source: z.enum(["generated", "requested"]),
    replaces: Id.nullable(),
  })
  .refine((p) => (p.reps === undefined) !== (p.seconds === undefined), {
    path: ["reps"],
    error: "needs exactly one of reps and seconds",
  })
  .refine((p) => p.minSets <= p.sets, {
    path: ["minSets"],
    error: "minSets exceeds sets",
  });
export type Prescription = z.infer<typeof Prescription>;

export const rangeOf = ({ reps, seconds }: Pick<Prescription, "reps" | "seconds">) => (reps ?? seconds)!;

export const isMain = ({ slot }: Pick<Prescription, "slot">) => slot !== "warmup" && slot !== "cooldown";

export const Phase = z.strictObject({
  name: z.enum(PHASES),
  slotWeights: z.partialRecord(z.enum(SLOTS), z.number().positive()),
});
export type Phase = z.infer<typeof Phase>;

export const Cycle = z
  .strictObject({
    goal: Text.max(500),
    minutesPerWeek: Count,
    totalMinutes: Count,
    phases: z.tuple([
      Phase.extend({ name: z.literal(PHASES[0]) }),
      Phase.extend({ name: z.literal(PHASES[1]) }),
      Phase.extend({ name: z.literal(PHASES[2]) }),
    ]),
    prescriptions: z.array(Prescription).superRefine(unique("exerciseId", "prescription for")),
  })
  .superRefine((cycle, ctx) => {
    const total = cycle.minutesPerWeek * 12;
    if (cycle.totalMinutes !== total) {
      ctx.addIssue({
        code: "custom",
        path: ["totalMinutes"],
        message: `must be minutesPerWeek × 12 = ${total}`,
      });
    }
  });
export type Cycle = z.infer<typeof Cycle>;

/** PRD T1. */
export const SessionMinutes = z.int().min(15).max(120);
const EpochMs = z.int().nonnegative();

/** `value`: reps or seconds, by the exercise's `measure`; one side only for per-side exercises. */
export const LoggedSet = z.strictObject({ value: Count, weightKg: z.number().positive().nullable() });
export type LoggedSet = z.infer<typeof LoggedSet>;

export const Session = z.strictObject({
  startedAt: EpochMs,
  finishedAt: EpochMs.nullable(),
  pick: z.strictObject({
    state: z.strictObject({
      cycleId: z.string().startsWith("cycle:"),
      cyclePosition: z.number().nonnegative(),
      minutes: SessionMinutes,
    }),
    now: EpochMs,
    seed: z.int(),
    // Optional, as is `swaps`: absent when empty, so a build from before them reads the doc.
    /** Reshuffle: the main picks of each proposal it replaced. */
    shown: z.array(z.array(Id)).optional(),
    /** Reshuffle: the exercises removed or swapped out before it. */
    leftOut: z.array(Id).optional(),
    pickerVersion: Count,
  }),
  exercises: z
    .array(
      z.strictObject({
        exerciseId: Id,
        slot: z.enum(SLOTS),
        anchor: z.boolean(),
        /** Planned count. */
        sets: Count,
        target: Count,
        // Optional: sessions from before progression lack these three.
        /** Load to lift; null = none, or the user enters it (PRD L15). */
        weightKg: LoggedSet.shape.weightKg.optional(),
        /** The one the sets are logged under. */
        range: Range.optional(),
        suggestHarder: z.boolean().optional(),
        restSec: z.int().nonnegative(),
        /** One entry per set row; null = not logged. */
        log: z.array(LoggedSet.nullable()).min(1),
        /** Absent unless the user skipped it (PRD L8): its open sets no longer count, its logged ones do. */
        skipped: z.literal(true).optional(),
      }),
    )
    .min(1),
  /** Ids after the swaps. */
  removed: z.array(Id),
  /** In order: an exercise swapped in can be swapped out by a later one. */
  swaps: z.array(z.strictObject({ from: Id, to: Id })).optional(),
  /** Frozen at finish: later estimate changes must not move the cycle position. */
  trainedMinutes: z.number().nonnegative().nullable(),
}).refine(({ finishedAt, trainedMinutes }) => (finishedAt === null) === (trainedMinutes === null), {
  path: ["trainedMinutes"],
  error: "must be null exactly when finishedAt is null",
});
export type Session = z.infer<typeof Session>;

export const CycleFile = z
  .strictObject({
    profile: Profile,
    library: Library,
    cycle: Cycle,
  })
  .superRefine(({ library, cycle }, ctx) => {
    const byId = new Map(library.map((e) => [e.id, e]));
    cycle.prescriptions.forEach((p, i) => {
      const exercise = byId.get(p.exerciseId);
      if (!exercise) {
        ctx.addIssue({
          code: "custom",
          path: ["cycle", "prescriptions", i, "exerciseId"],
          message: `no exercise "${p.exerciseId}" in library`,
        });
        return;
      }
      const wrong = isTimed(exercise.measure) ? "reps" : "seconds";
      if (p[wrong] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["cycle", "prescriptions", i, wrong],
          message: `"${p.exerciseId}" has measure ${exercise.measure}, which takes no ${wrong}`,
        });
      }
    });
  });
export type CycleFile = z.infer<typeof CycleFile>;
