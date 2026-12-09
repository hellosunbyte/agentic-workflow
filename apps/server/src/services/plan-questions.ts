/** Older planner prompts encoded open questions as task titles; those are not ready tasks. */
export function planQuestions(titles: string[]): string[] {
  return [...new Set(titles.map((title) => title.trim()).filter((title) => title.endsWith('?')))];
}

export function planQuestionMessage(questions: string[]): string {
  return `Before I can finalize the plan, please clarify:\n\n${questions.map((question) => `- ${question}`).join('\n')}`;
}
