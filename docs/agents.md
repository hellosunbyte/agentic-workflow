# Agents and model providers

## Roles

| Role      | Access     | What it does                                                                                          |
| --------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| Planner   | read-only  | Reads the brief and the repo; returns milestones and tasks with acceptance criteria and dependencies. |
| Developer | read/write | Works on one task in its own git worktree and branch. Ends with "done" or "needs a decision".         |
| QA        | read/write | Runs the project's test command (and CI checks), then verifies each acceptance criterion.             |
| Reviewer  | read-only  | Reviews the PR diff against the checklist in the repo's `AGENTS.md`.                                  |

Every role ends its reply with a JSON block; the server validates it (`apps/server/src/agents/output.ts`).
Prompts are in `apps/server/src/agents/prompts.ts`.

The platform, not the agent, does the git and GitHub work: it creates the worktree, commits, pushes,
opens the pull request, comments results on the PR and moves the issue's status label. Agents only
change files.

## Discussing the draft plan

The planner can return a clarification request on its first turn or any later turn. That puts the
project in `plan_waiting`, marks the planner as waiting, and creates an actionable in-app
notification. No plan approval or regeneration can skip an unresolved question. A founder's reply
resumes planning; the agent can ask another question or explicitly mark the plan ready.

The conversation begins with a saved snapshot of the project brief. Each turn includes the current
brief, saved conversation, and actual draft tasks, so manual edits are part of the planner's
context. The planner can discuss an already-ready plan without changing tasks, or return a revised
plan for review. Failed turns keep the draft, and failures or restarts preserve unresolved
questions. Messages and question/readiness events are stored in the project database.

The project header's **Planner** button, planner node, and notification inbox open the same
conversation. Ready-plan notifications expose review, Markdown download, and explicit approval
inside that conversation instead of a banner over the canvas. Dismissing a toast does not remove a
pending question or ready plan from the inbox.

Plan generation and chat reserve the planning state while a model is working. Draft task edits
and approval wait until that turn finishes, preventing a revision from replacing concurrent edits.
No issues are published and no developers start until the founder approves the plan.

The Markdown download is generated from the stored milestones and tasks, including acceptance
criteria and dependencies, so it reflects manual edits as well as planner revisions.

## Where the work lands: GitHub or a local folder

A project's repository is either a GitHub `owner/name` or an absolute path to a git repository on
the server machine. Everything goes through one `GitHubClient` interface
(`apps/server/src/github/types.ts`); `RoutingGitHub` sends absolute paths to `LocalGitHub` and
`owner/name` to the GitHub client (live, or the offline fake), so the dispatcher, pipeline and
merge gate work the same either way.

In a local folder project:

- Issues, labels, comments and PRs are kept in JSON under `DATA_DIR/local-repos/` (one file per
  folder, keyed by a hash of its path). Nothing of that is written into your repository.
- Agents clone your folder into `DATA_DIR/repos/<project>/` and work in worktrees there. The
  platform pushes each task branch (`task/<n>-<slug>`) back into your repository.
- The merge gate squash-merges in a throwaway clone, then updates your base branch. git refuses to
  push to a branch a non-bare repository has checked out, and your work must never be lost, so:
  - if no worktree of your repository has the base branch checked out, the squash commit is pushed
    (fast-forward only, never forced);
  - if it is checked out and `git status` shows no changes to tracked files, that worktree is
    fast-forwarded with `git merge --ff-only` (git itself refuses if an untracked file would be
    overwritten);
  - otherwise the merge stops with "_folder_ has uncommitted changes on _base_; commit or stash
    them". Because no agent can fix that, the task waits for you as a merge decision instead of
    going back to the developer: commit or stash, then choose **Merge now** (or close the PR).
  - The merged task branch is then deleted from your repository.
- There is no CI, so `getChecks` reports none; QA relies on the project's test command.

## Providers (v1)

Agents talk to models through one interface, `AgentProvider` (`apps/server/src/providers/types.ts`):

```ts
interface AgentProvider {
  id: ProviderId;
  run(req: AgentRunRequest): Promise<AgentRunResult>; // text + cost + tokens
}
```

v1 ships three implementations. You pick one per project and per role in project settings.

| Provider | SDK                              | Auth (v1)                                                             | Cost reporting                                                  |
| -------- | -------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------- |
| `claude` | `@anthropic-ai/claude-agent-sdk` | The Claude Code login on the server machine (`claude`, then `/login`) | Reported per run by the SDK (an estimate on subscription plans) |
| `codex`  | `@openai/codex-sdk`              | The Codex CLI login on the server machine (`codex login`)             | Tokens only; set `CODEX_USD_PER_MTOK_IN/OUT` to estimate        |
| `mock`   | none                             | none                                                                  | Fixed $0.05 per run                                             |

Sign in once on the machine that runs the server, either in a terminal there or in the app: open
**Terminal** in the rail (or press <kbd>Ctrl</kbd>+<kbd>`</kbd>) and press **Sign in to Claude** (runs
`claude`; then type `/login`) or **Sign in to Codex** (runs `codex login`). The built-in terminal is
on while the server listens on 127.0.0.1; see [Terminal](../README.md#terminal) for its security model
and `ENABLE_TERMINAL`.

Set `AGENT_PROVIDER_OVERRIDE=mock` (with `GITHUB_MODE=fake`) to watch the whole flow without any account.

Both SDKs also accept API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) if you set them in the
server's environment; v1 is designed and tested around the subscription logins.

## Planned: any model, including local ones

v1 is an MVP limited to Claude and Codex with subscription login. The provider interface is the
extension point for what comes next:

- **Any SDK-based model**: a provider per vendor SDK (OpenAI Agents SDK, Google Gemini, Mistral, …),
  configured with API keys from the settings screen instead of a machine login.
- **Local models**: an OpenAI-compatible provider pointed at Ollama, LM Studio, vLLM or llama.cpp
  servers (`baseUrl` + model name), run through a generic coding-agent loop (read/edit files, run
  commands) since local models don't ship their own agent runtime.
- **Per-provider pricing** so the weekly budget is exact for every backend, and model fallbacks
  when a provider is down or over its limits.

To add one: implement `AgentProvider`, add its id to `ProviderId` in `packages/shared/src/types.ts`,
register it in `apps/server/src/providers/index.ts`, and add it to the provider pickers in the UI.

## Safety

Developer and QA agents can run any command inside their worktree with your user's permissions
(the Claude provider runs with permissions bypassed; Codex uses its `workspace-write` sandbox).
Run Control Room on a machine or VM dedicated to it, with a GitHub token scoped to the project
repositories only. In local folder projects the platform pushes branches and merges into
that folder's repository (never touching uncommitted work); the folder picker lists folder names
only. The server listens on 127.0.0.1 and has no login.

## The repo's AGENTS.md

Agents read the repository's `AGENTS.md` (and `CLAUDE.md`) for conventions. The reviewer uses its
`## Review checklist` section if there is one (otherwise the whole file, otherwise a default
checklist). A starting point: [`docs/AGENTS.template.md`](AGENTS.template.md).
