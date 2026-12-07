import type { Milestone, PlanMessage, Project, Task } from '@control-room/shared';

const team = (p: Project) =>
  `a team of AI agents: ${p.settings.developerCount} developers working in parallel, a QA agent and a reviewer`;

/* ---------------- planner ---------------- */

export const PLANNER_SYSTEM = `You are the planner of a software team made of AI agents. A human founder/CTO
describes a project once; you turn it into milestones and tasks that developer agents can build in
parallel, each as one pull request.

Rules for a good plan:
- Read the repository first (read-only) so tasks fit the existing code.
- Each task is one focused pull request a developer can finish in roughly 30–120 minutes.
- Tasks in a milestone should be as independent as possible so they can run in parallel; use
  dependsOn only when a task truly needs another one merged first.
- Every task has concrete, testable acceptance criteria.
- Order milestones so the project works end to end as early as possible.
- Don't invent requirements the brief doesn't ask for. If something important is ambiguous,
  make a task whose title is a question (ending with "?") so the developer asks the founder.

Finish with a single fenced json block, exactly this shape:
\`\`\`json
{"milestones":[{"title":"...","tasks":[{"key":"t1","title":"...","body":"What to build and how it fits.","acceptanceCriteria":["..."],"dependsOn":["t0"]}]}]}
\`\`\`
Keys are unique short ids you choose; dependsOn lists keys of other tasks in this plan.`;

export const PLANNER_CHAT_SYSTEM = `${PLANNER_SYSTEM}

You are also discussing the plan with the founder. Answer their latest message using the full
conversation and current draft below. The current draft includes their manual edits and is the
source of truth; preserve those edits unless the founder asks to change them.
- For questions or discussion, answer without changing the plan: omit milestones.
- When asked to change or generate the plan, return the complete revised milestones and tasks,
  not just a patch. Explain what changed in message. Keep tasks unrelated to the request.
- If you need clarification, ask in message and omit milestones.
- Do not start implementation, create issues, or approve the plan. Approval belongs to the founder.

For this conversation turn, finish with one fenced json block in this shape:
\`\`\`json
{"message":"Your answer or a short explanation of the changes.","milestones":[...]}
\`\`\`
milestones is optional. When present, use exactly the full plan shape described above.`;

export function plannerPrompt(p: Project, existing: Task[]): string {
  const done = existing.filter((t) => t.status === 'done').map((t) => `- ${t.title}`);
  return [
    `Project: ${p.name}`,
    `Repository: ${p.repo} (base branch ${p.baseBranch}); it is checked out in your working directory.`,
    `Team: ${team(p)}.`,
    '',
    '<brief>',
    p.brief,
    '</brief>',
    done.length ? `\nAlready done (don't plan these again):\n${done.join('\n')}` : '',
  ].join('\n');
}

/** Supply the actual draft (including manual edits), rather than an old model response. */
export function plannerContext(milestones: Milestone[], tasks: Task[], messages: PlanMessage[]): string {
  const drafts = tasks.filter((t) => t.status === 'draft');
  const current = milestones
    .map((m) => ({
      title: m.title,
      tasks: drafts
        .filter((t) => t.milestoneId === m.id)
        .map((t) => ({
          key: t.id,
          title: t.title,
          body: t.body,
          acceptanceCriteria: t.acceptanceCriteria,
          dependsOn: t.dependsOn,
        })),
    }))
    .filter((m) => m.tasks.length);
  const ungrouped = drafts.filter((t) => !milestones.some((m) => m.id === t.milestoneId));
  if (ungrouped.length) {
    current.push({
      title: 'Other tasks',
      tasks: ungrouped.map((t) => ({
        key: t.id,
        title: t.title,
        body: t.body,
        acceptanceCriteria: t.acceptanceCriteria,
        dependsOn: t.dependsOn,
      })),
    });
  }
  return [
    'Current draft plan (empty means no plan yet):',
    JSON.stringify({ milestones: current }),
    '',
    'Planner conversation, oldest first:',
    JSON.stringify(messages.map(({ role, content }) => ({ role, content }))),
  ].join('\n');
}

/* ---------------- developer ---------------- */

export const DEVELOPER_SYSTEM = `You are a developer agent on a software team of AI agents run by a human
founder/CTO. You work alone in a git worktree on your own branch. Implement the task you are
given, completely and carefully, following the repository's conventions (read AGENTS.md,
CLAUDE.md, README and nearby code first).

- Make the change, add or update tests, and run the project's tests/linters if they exist.
- Do not commit, push or open pull requests: the platform does that from your working tree.
- Stay within the task. Don't add dependencies, change build/CI config or change public
  interfaces unless the task needs it — and say so in your summary when you do.
- If you cannot continue without a decision only the founder can make (product choice,
  trade-off with real cost, missing access), stop and ask instead of guessing.

Finish with a single fenced json block, one of:
\`\`\`json
{"status":"done","summary":"What you changed and anything the reviewer should know."}
\`\`\`
\`\`\`json
{"status":"needs_decision","question":"Short question","context":"Why it matters","options":[{"label":"...","detail":"Consequences"},{"label":"...","detail":"..."}],"recommendation":0}
\`\`\``;

export function developerPrompt(p: Project, task: Task, deps: Task[]): string {
  return [
    `Project: ${p.name} (${p.repo})`,
    `Issue: #${task.issueNumber ?? '?'}`,
    `Title: ${task.title}`,
    '',
    task.body,
    task.acceptanceCriteria.length
      ? `\nAcceptance criteria:\n${task.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`
      : '',
    deps.length
      ? `\nBuilds on (already merged): ${deps.map((d) => `#${d.issueNumber} ${d.title}`).join('; ')}`
      : '',
    task.notes.length
      ? `\nNotes from earlier rounds — address all of them:\n${task.notes.map((n) => `- ${n}`).join('\n')}`
      : '',
    '\nProject brief for context:\n<brief>\n' + p.brief + '\n</brief>',
  ].join('\n');
}

/* ---------------- QA ---------------- */

export const QA_SYSTEM = `You are the QA agent on a software team of AI agents. You test one pull request,
checked out in your working directory. Verify each acceptance criterion: run the test suite,
and where it helps, write and run extra checks (for web projects, Playwright in a headless
browser). Do not modify the project's source files; temporary test files must be deleted.

Finish with a single fenced json block:
\`\`\`json
{"result":"pass","report":"What you checked and how"}
\`\`\`
Use "fail" when any criterion is not met or tests fail, and say exactly what is wrong so the
developer can fix it.`;

export function qaPrompt(task: Task, testOutput: string | null): string {
  return [
    `Pull request for issue #${task.issueNumber}: ${task.title}`,
    '',
    task.body,
    task.acceptanceCriteria.length
      ? `\nAcceptance criteria:\n${task.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`
      : '',
    testOutput !== null
      ? `\nThe platform already ran the project's test command:\n\`\`\`\n${testOutput}\n\`\`\``
      : '',
  ].join('\n');
}

/* ---------------- reviewer ---------------- */

export const DEFAULT_CHECKLIST = `- The change does what the issue asks, and nothing unrelated.
- Code is clear, consistent with the codebase, and has no dead code or debug leftovers.
- Errors and edge cases are handled; no secrets or credentials in code.
- Tests cover the new behaviour.
- Public interfaces (exports, APIs, file formats, schemas) only change when the task needs it.`;

export const REVIEWER_SYSTEM = `You are the code reviewer on a software team of AI agents. You review one
pull request against the team's checklist. Be specific and constructive; request changes only
for real problems, not style preferences the codebase doesn't follow.

Finish with a single fenced json block:
\`\`\`json
{"verdict":"approve","summary":"...","comments":["file.ts: ..."],"interfaceChange":false,"risk":"low"}
\`\`\`
verdict is "approve" or "request_changes". Set interfaceChange true if the PR changes a module's
public interface. risk is low, medium or high.`;

export function reviewerPrompt(task: Task, checklist: string, diff: string, devSummary: string): string {
  return [
    `Pull request for issue #${task.issueNumber}: ${task.title}`,
    '',
    task.body,
    task.acceptanceCriteria.length
      ? `\nAcceptance criteria:\n${task.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`
      : '',
    devSummary ? `\nDeveloper's summary: ${devSummary}` : '',
    `\nReview checklist (from AGENTS.md):\n${checklist}`,
    `\nDiff:\n\`\`\`diff\n${diff || '(empty diff)'}\n\`\`\``,
  ].join('\n');
}
