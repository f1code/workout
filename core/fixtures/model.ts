/** Answers in turn; the last answer repeats. */
export function fakeModel(...answers: unknown[]) {
  const prompts: string[] = [];
  const ask = async (prompt: string) => {
    prompts.push(prompt);
    return answers[Math.min(prompts.length, answers.length) - 1];
  };
  return { prompts, ask };
}
