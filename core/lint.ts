import { estimateSeconds } from "./estimate.ts";
import { type CycleFile, Exercise, isMain, isWeighted, PATTERNS, type Prescription, SLOTS } from "./schema.ts";

export type Rule =
  | "coverage"
  | "anchors"
  | "durations"
  | "priorities"
  | "harder-variant"
  | "replaces"
  | "equipment"
  | "loads"
  | "how-to"
  | "video-query"
  | "banned"
  | "video-url"
  | "duplicate-name"
  | "library-changed"
  | "counts";

export type Finding = { rule: Rule; item: string; message: string };
/** Per phase. */
export const MIN_ANCHORS = 4;
export const MAX_ANCHORS = 6;

type Report = (rule: Rule, item: string, message: string) => void;
type ById = Map<string, Exercise>;

/** `before`: the library as it stood before an AI call. Pass it to judge what the AI changed. */
export function lint(file: CycleFile, before?: Exercise[]): Finding[] {
  const findings: Finding[] = [];
  const report: Report = (rule, item, message) => findings.push({ rule, item, message });
  const byId: ById = new Map(file.library.map((e) => [e.id, e]));
  const old: ById = new Map(before?.map((e) => [e.id, e]));
  const added = file.library.filter((e) => !old.has(e.id));

  lintPhases(file, byId, report);
  lintPriorities(file, report);
  lintDurations(file, byId, report);
  lintReferences(file, byId, report);
  // The library keeps exercises whose equipment the user no longer owns, so skip old unprescribed ones.
  const prescribed = new Set(file.cycle.prescriptions.map((p) => p.exerciseId));
  lintEquipment(file, file.library.filter((e) => prescribed.has(e.id) || (before && added.includes(e))), report);
  lintHowTo(added, report);
  if (before) lintChanges(file, byId, old, added, report);
  return findings;
}

function lintPhases({ cycle }: CycleFile, byId: ById, report: Report) {
  for (const { name } of cycle.phases) {
    const inPhase = cycle.prescriptions.filter((p) => p.phases.includes(name));
    const slots = new Set(inPhase.map((p) => p.slot));
    for (const slot of SLOTS) {
      if (!slots.has(slot)) report("coverage", `${name}/${slot}`, `${name} has no ${slot} exercise`);
    }
    const main = inPhase.filter(isMain);
    const patterns = new Set(main.map((p) => byId.get(p.exerciseId)!.pattern));
    for (const pattern of PATTERNS) {
      if (!patterns.has(pattern)) {
        report("coverage", `${name}/${pattern}`, `${name} has no main exercise with pattern ${pattern}`);
      }
    }
    const anchors = main.filter((p) => p.anchor);
    if (anchors.length < MIN_ANCHORS || anchors.length > MAX_ANCHORS) {
      report("anchors", name, `${name} has ${anchors.length} anchors, needs ${MIN_ANCHORS}–${MAX_ANCHORS}`);
    }
    if (!anchors.some((p) => p.focus === "health")) {
      report("anchors", name, `${name} has no anchor with focus health`);
    }
  }
}

function lintPriorities({ cycle }: CycleFile, report: Report) {
  const rotating = cycle.prescriptions.filter((p) => isMain(p) && !p.anchor);
  const counts = new Map<number, number>();
  for (const { priority } of rotating) counts.set(priority, (counts.get(priority) ?? 0) + 1);
  if (counts.size < 3) {
    report("priorities", "rotating", `rotating exercises use ${counts.size} distinct priorities, need 3`);
  }
  for (const [priority, count] of counts) {
    if (count > rotating.length / 2) {
      report("priorities", `priority ${priority}`, `${count} of ${rotating.length} rotating exercises have priority ${priority}, at most half may`);
    }
  }
}

function lintDurations({ cycle }: CycleFile, byId: ById, report: Report) {
  for (const p of cycle.prescriptions) {
    const bad = (message: string) => report("durations", p.exerciseId, message);
    if (p.reps && p.reps[1] > 30) bad(`${p.reps[1]} reps exceed 30`);
    if (p.seconds) {
      const max = p.slot === "conditioning" ? 1200 : 120;
      if (p.seconds[0] < 10 || p.seconds[1] > max) {
        bad(`${p.seconds.join("–")} s falls outside 10–${max} s for ${p.slot}`);
      }
    }
    if (p.restSec > 300) bad(`rest of ${p.restSec} s exceeds 300 s`);

    const checkEstimate = (sets: number, maxMinutes: number) => {
      const seconds = estimateSeconds(byId.get(p.exerciseId)!, p, sets, (p.reps ?? p.seconds)![1]);
      if (seconds > maxMinutes * 60) {
        bad(`${sets} sets take ${(seconds / 60).toFixed(1)} min, over ${maxMinutes} min`);
      }
    };
    if (p.slot === "warmup") checkEstimate(p.minSets, 3);
    if (p.slot === "cooldown") checkEstimate(p.minSets, 2);
    checkEstimate(p.sets, 25);
  }
}

function lintReferences({ library, cycle }: CycleFile, byId: ById, report: Report) {
  for (const { id, harderVariant } of library) {
    if (harderVariant !== null && !byId.has(harderVariant)) {
      report("harder-variant", id, `harderVariant "${harderVariant}" is not in the library`);
    }
  }
  for (const { exerciseId, replaces } of cycle.prescriptions) {
    if (replaces !== null && !byId.has(replaces)) {
      report("replaces", exerciseId, `replaces "${replaces}", which is not in the library`);
    }
  }
}

function lintEquipment({ profile }: CycleFile, exercises: Exercise[], report: Report) {
  const loadsOf = new Map(profile.equipment.map((e) => [e.name, e.loads]));
  for (const { id, equipment, measure } of exercises) {
    for (const name of equipment) {
      if (!loadsOf.has(name)) report("equipment", id, `equipment "${name}" is not in the profile`);
    }
    const loaded = equipment.filter((name) => loadsOf.get(name)?.length);
    if (isWeighted(measure) && loaded.length !== 1) {
      report("loads", id, `${measure} needs exactly one equipment item with loads, has ${loaded.length}`);
    }
  }
}

function lintHowTo(exercises: Exercise[], report: Report) {
  for (const { id, howTo, videoQuery } of exercises) {
    if (howTo.steps.length < 2) report("how-to", id, `${howTo.steps.length} how-to steps, needs 2`);
    if (!videoQuery.trim()) report("video-query", id, "videoQuery is blank");
  }
}

const plainName = (e: Exercise) => e.name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
// Parsing puts keys in schema order, so equal exercises give equal strings.
const canonical = (e: Exercise) => JSON.stringify(Exercise.parse(e));

function lintChanges({ library, cycle }: CycleFile, byId: ById, old: ById, added: Exercise[], report: Report) {
  for (const { exerciseId } of cycle.prescriptions) {
    if (old.get(exerciseId)?.ban) report("banned", exerciseId, "the user banned this exercise");
  }
  for (const e of added) {
    if (e.videoUrl !== null) report("video-url", e.id, "only the user sets videoUrl");
    const twin = library.find((other) => other.id !== e.id && plainName(other) === plainName(e));
    if (twin) report("duplicate-name", e.id, `name "${e.name}" matches library exercise "${twin.id}"`);
  }
  for (const e of old.values()) {
    const now = byId.get(e.id);
    if (!now) report("library-changed", e.id, "library exercise is missing");
    else if (canonical(now) !== canonical(e)) report("library-changed", e.id, "library exercise differs");
  }
}
