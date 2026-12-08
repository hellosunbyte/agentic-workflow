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

v1 ships four implementations. You pick one per project and per role in project settings.

| Provider | SDK                               | Auth (v1)                                                             | Cost reporting                                                  |
| -------- | --------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------- |
| `claude` | `@anthropic-ai/claude-agent-sdk`  | The Claude Code login on the server machine (`claude`, then `/login`) | Reported per run by the SDK (an estimate on subscription plans) |
| `codex`  | `@openai/codex-sdk`               | The Codex CLI login on the server machine (`codex login`)             | Tokens only; set `CODEX_USD_PER_MTOK_IN/OUT` to estimate        |
| `gemini` | Gemini CLI (`@google/gemini-cli`) | Google sign-in on the server machine (`gemini`)                       | Tokens only; set `GEMINI_USD_PER_MTOK_IN/OUT` to estimate       |
| `mock`   | none                              | none                                                                  | Fixed $0.05 per run                                             |

Sign in once on the machine that runs the server, either in a terminal there or in the app: open
**Terminal** in the rail (or press <kbd>Ctrl</kbd>+<kbd>`</kbd>) and press **Sign in to Claude** (runs
`claude`; then type `/login`), **Sign in to Codex** (runs `codex login`), or **Sign in to Gemini**
(runs `gemini`; choose **Sign in with Google**). Install Gemini CLI first with
`npm install -g @google/gemini-cli`. The built-in terminal is
on while the server listens on 127.0.0.1; see [Terminal](../README.md#terminal) for its security model
and `ENABLE_TERMINAL`.

Set `AGENT_PROVIDER_OVERRIDE=mock` (with `GITHUB_MODE=fake`) to watch the whole flow without any account.

Both SDKs also accept API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) if you set them in the
server's environment. Gemini CLI also accepts `GEMINI_API_KEY` and Vertex AI authentication;
see the [Gemini authentication guide](https://geminicli.com/docs/get-started/authentication/).

Gemini runs in [headless JSON mode](https://geminicli.com/docs/cli/headless/) in the agent's working
directory. Leave its model field empty to use the CLI default, or enter a model name per role.
Planner and reviewer runs restrict built-in tools to reading and searching, and disable MCP,
extensions and hooks for those runs. Developer and QA runs use automatic tool approval, with the
same host access as the server user. Prompts include the role instructions and task; Gemini loads
`GEMINI.md`, `AGENTS.md` and `CLAUDE.md` for repository conventions.

Gemini cost is an estimate (zero unless pricing is configured), including thinking tokens in
output usage. Like Codex, it does not enforce a per-run USD limit; the dispatcher uses the reported
estimate for the weekly budget. Subscription quotas and model availability still depend on the
account signed in on the server.

## Planned: any model, including local ones

v1 supports Claude, Codex and Gemini with machine logins. The provider interface is the
extension point for what comes next:

- **Any SDK-based model**: a provider per vendor SDK (OpenAI Agents SDK, Mistral, …),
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
(the Claude provider runs with permissions bypassed; Codex uses its `workspace-write` sandbox;
Gemini automatically approves tools for developer and QA runs).
Run Control Room on a machine or VM dedicated to it, with a GitHub token scoped to the project
repositories only. In local folder projects the platform pushes branches and merges into
that folder's repository (never touching uncommitted work); the folder picker lists folder names
only. The server listens on 127.0.0.1 and has no login.

## The repo's AGENTS.md

Agents read the repository's `AGENTS.md` (and `CLAUDE.md`) for conventions. The reviewer uses its
`## Review checklist` section if there is one (otherwise the whole file, otherwise a default
checklist). A starting point: [`docs/AGENTS.template.md`](AGENTS.template.md).
