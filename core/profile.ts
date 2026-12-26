import { z } from "zod";
import { type Ask, askUntilValid, type Findings, outputJsonSchema, schemaFindings } from "./generate.ts";
import { Profile, Text } from "./schema.ts";

/** What the model writes: questions or a profile, never both. */
const ProfileReply = z
  .strictObject({
    questions: z.array(Text).max(5),
    profile: Profile.nullable(),
    assumptions: z.array(Text),
  })
  .refine(({ questions, profile }) => (questions.length === 0) === (profile !== null), {
    path: ["profile"],
    error: "needs either questions or a profile, not both",
  });

export const profileJsonSchema = () => outputJsonSchema(ProfileReply);

const buildProfilePrompt = (text: string) => `Turn the user's words into the profile a training app builds a cycle from.

# Profile
- "equipment": one item per thing the user can train with. "name" is short, unique and lowercase. "note" holds what a coach must know beyond the name, or null.
- "loads": every weight in kg the item can make, ascending. For a pair, the weight of one. Convert lb to kg, rounded to 0.1 kg, and give the lb in the note. Add lb plates up in lb, then convert the total. A weight without a unit is kg; list that as an assumption.
- Items that take no load, such as a mat, a pull-up bar or a cardio machine, get "loads": [] and no question.
- Handles and plates: give the loads they make, handle included. Both ends of a handle carry the same plates.
- Two handles that share one set of plates make two items: the pair, both loaded alike at once, and the single, one handle with all the plates it can take. Each note names the share.
- "experience": the level the user's words support. Derived from training history: list it as an assumption.
- "limitations": injuries, pain and movements to avoid, in the user's words, nothing added; "" when the words name none, and no question.

# Questions
- Never guess age, experience or loads. For each one the words leave out, ask. A range without its steps leaves loads out.
- At most 5 questions: ask for the loads of several items in one.
- With questions, "profile" is null and "assumptions" is empty. Without, "profile" is complete.
- The user says they do not know a load: no question. Give "loads": [], say so in the note, and list an assumption telling the user to weigh the item and fill in the file.
- Age approximate or withheld, or experience unsure: no question. Assume and list it.

# Assumptions
Assume the details around stated weights, such as handle weight or plate pairing. List each in one short sentence the user can check, with its number.

# The user's words
${text}`;

type Converted = { profile: Profile; assumptions: string[] } | { questions: string[] } | Findings;

export function convertProfile(text: string, ask: Ask): Promise<Converted> {
  return askUntilValid<Converted>(buildProfilePrompt(text), profileJsonSchema(), ask, (output) => {
    const reply = ProfileReply.safeParse(output);
    if (!reply.success) return { findings: schemaFindings(reply.error) };
    const { questions, profile, assumptions } = reply.data;
    return profile ? { profile, assumptions } : { questions };
  });
}
