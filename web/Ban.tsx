import type { Exercise, Session } from "../core/schema.ts";
import { localDate, type Mark, swapStreak } from "./session.ts";
import { CloseButton, Sheet } from "./Sheet.tsx";
import type { StoredDoc } from "./store.ts";

type Ban = NonNullable<Exercise["ban"]>;

const REASONS = ["hurts", "dislike", "no equipment", "too hard", "boring"] as const;

export const banToday = (): Ban => ({ reason: null, date: localDate(Date.now()) });

type BanProps = {
  exercise: Exercise;
  onMark: (exerciseId: string, mark: Mark) => void;
  onRestore: () => void;
  onClose: () => void;
};

/** Asks for the reason of a ban already made. */
export function BanSheet({ exercise, onMark, onRestore, onClose }: BanProps) {
  const restore = (
    <CloseButton className="btn" onPick={onRestore}>
      Restore
    </CloseButton>
  );
  return (
    <Sheet title={`${exercise.name} banned`} action={restore} onClose={onClose}>
      <p>The reason is optional.</p>
      {REASONS.map((reason) => (
        <CloseButton
          key={reason}
          className="btn"
          // The ban can still be on its way to the docs.
          onPick={() => onMark(exercise.id, { ban: { ...(exercise.ban ?? banToday()), reason } })}
        >
          {reason[0]!.toUpperCase() + reason.slice(1)}
        </CloseButton>
      ))}
    </Sheet>
  );
}

/**
 * Asks after every third session in a row that swaps the exercise out; the swap being made counts.
 * `swaps`: made before it in this session. One that swapped the exercise in means the session did not propose it.
 */
export function agreesToBan(docs: StoredDoc[], { id, name, ban }: Exercise, swaps: Session["swaps"] = []): boolean {
  if (ban || swaps.some(({ to }) => to === id)) return false;
  const streak = swapStreak(docs, id) + 1;
  return streak % 3 === 0 && confirm(`Never again ${name}? You swapped it out ${streak} sessions in a row.`);
}
