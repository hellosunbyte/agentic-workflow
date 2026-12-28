# Control Room

Run a software project with a team of AI agents. You act as founder/CTO; agents are the engineers.

Describe a project once. A planner agent breaks it into tasks, developer agents build them in
parallel and open pull requests, a QA agent tests, a reviewer agent reviews, and merge rules decide
what auto-merges. Agents stop and ask you only when your rules say a decision needs you.

GitHub is the source of truth: every task is an issue, its status is a label, and every change is a
branch and a pull request. No GitHub? Point a project at a git repository folder on this machine
instead ([local folder mode](#local-folder-mode)).

## Requirements

- Node.js 22+ and npm 10+
- git
- For real agents: a Claude Code login, Codex CLI login, or Antigravity CLI (`agy` 1.5.7+) sign-in on
  the machine that runs the server. [Install Antigravity CLI](https://antigravity.google/download)
  and put `agy` on PATH; it appears as **Gemini** in the app.
  See [docs/agents.md](docs/agents.md).
- For GitHub repositories: a GitHub personal access token. Local folders need none.

## Try it without any account

```bash
npm install
cp .env.example .env
```

In `.env` set `GITHUB_MODE=fake`, `AGENT_PROVIDER_OVERRIDE=mock` and `DEMO_SEED=1`, then:

```bash
npm run dev
```

Open http://127.0.0.1:5173. You get a paused sample project to look around. To watch agents
work, create a new project: any `owner/name` works in fake mode. **Submit** opens a discussion
before planning, or choose **Skip discussion** to go straight to the planner. End a sentence of
the brief with `?` to try the planning clarification flow after you start planning.

## Use it for real

1. Sign in to the model providers once on this machine: run `claude` and `/login`, `codex login`,
   or `agy` and complete its sign-in flow
   (in any terminal on the server machine, or in the app's built-in [terminal](#terminal)).
2. Create a fine-grained GitHub token for your repositories (Contents, Issues and Pull requests:
   read/write; Checks and Metadata: read). Put it in `.env` as `GITHUB_TOKEN` with `GITHUB_MODE=live`.
3. Optional: add a Telegram bot in Settings to get decisions on your phone (see below).
4. `npm run build && npm start`, then open http://127.0.0.1:4317.
5. Add an `AGENTS.md` to your repository with your conventions and review checklist
   ([template](docs/AGENTS.template.md)).

The server listens on 127.0.0.1 only and has no login. Agents run commands on this machine; read
[Safety](docs/agents.md#safety) first.

### Local folder mode

In **New project**, switch the repository dropdown from "GitHub repository" to "Local folder" and
type an absolute path or press **Browse…** to pick a folder. It must be a git repository with at
least one commit; for a plain folder, tick "Initialize git here" and Control Room runs `git init`
and commits the folder's current files. The base branch defaults to `main`, then `master`, then the
branch you have checked out. No GitHub token is needed, and local and GitHub projects can run side
by side.

- **Tasks and PRs** are tracked by Control Room (under `data/local-repos/`), not in your repository.
  Agents work in their own clones under `data/repos/`, never in your folder.
- **Branches:** each task's `task/…` branch is pushed into your repository, so you can inspect it
  with `git log task/…`. It is deleted after it merges.
- **Merging** squash-merges the task into the base branch of your repository:
  - base branch not checked out: it is updated like a push (fast-forward only);
  - base branch checked out and no uncommitted changes to tracked files: your working copy is
    fast-forwarded (`git merge --ff-only`), so the new files appear in your folder;
  - base branch checked out with uncommitted changes: **nothing is touched**. The task waits for
    you with a decision ("_folder_ has uncommitted changes on _base_; commit or stash them"); commit
    or stash, then choose **Merge now**.
- **CI:** there are no CI checks; set a test command in project settings so QA runs your tests.

## How it works

```
brief ─▶ planner ─▶ plan (you approve) ─▶ issues labelled `ready`
                                              │
                    dispatcher hands tasks to free developers (max concurrency, dependencies)
                                              │
        developer: worktree + branch ─▶ PR (`in-progress`) ─▶ QA (`in-review`) ─▶ reviewer
                                              │
                    merge gate: your rules ─▶ auto-merge (`done`) or hold for you (`needs-decision`)
```

- **Discuss first.** Submit your brief to open an inline conversation below it. The planner offers
  ideas, options, and trade-offs; you can refine the project before any tasks are generated. Choose
  **Start planning** when ready, or **Skip discussion** to go directly to the planner.
- **Planning conversation.** After you start planning, the planner reads the brief and discussion
  and works toward a plan. When it needs
  a decision, it pauses and notifies you. Open the notification, answer in chat, and planning
  resumes. Further questions repeat that cycle until the plan is ready.
- **Plan approval.** A ready-plan notification opens the conversation and review actions. Nothing
  starts until you approve. Ask for changes, edit tasks yourself, or download the plan as Markdown.
- **Dispatcher.** Every few seconds it hands unblocked tasks to free developers, gives the oldest PR
  to QA and to the reviewer.
- **QA and review.** Failed QA goes back to the developer with the report; after three failed attempts
  the task asks you. Requested changes go back up to the review-round limit; then the PR is held for you.
- **Usage limits.** When an account runs out, only its agents pause; unfinished work is kept and they
  continue by themselves after the reset. See [Usage limits](docs/agents.md#usage-limits).
- **Merge gate.** Auto-merges when tests pass, the reviewer approves and nothing in your rules needs
  you: new dependencies, interface changes, build/CI config, high risk, or "ask before every merge".
- **Decisions.** When an agent needs a call (or the gate holds a PR), the task waits and you get a
  decision with options and a recommendation, in the app and on Telegram. Your answer goes back to
  the agent as a note, and work resumes.

### Discuss, plan, and review

In **New project**, choose a repository and provider, describe the project, then press **Submit**.
The page scrolls down to the planner conversation, beginning with the saved brief and the agent's
suggestions. Explore approaches, compare options, or clarify requirements. Submitting the brief
does not generate tasks, even if the agent's response proposes implementation details.

Choose **Start planning** to turn the brief and discussion into a plan. **Skip discussion** starts
planning directly and is also available before submitting the brief. Skipping an in-progress
discussion stops that response before starting planning. The saved discussion remains available
as context. A submitted discussion can be resumed after refreshing or from the project's resume
link; it does not create another project.

The planner node shows its progress once planning starts. If a requirement needs your
input, the node switches to **needs your answer** and an in-app notification shows the question.
Click it to open the conversation, beginning with your project brief. Reply with your decision;
the planner continues, asking another question if needed. It cannot produce an approvable plan or
start developers while a clarification is unresolved.

When the plan is ready, another notification opens the same conversation with **Review tasks**,
**Download plan .md**, and **Approve plan**. The notification inbox keeps pending questions and
ready plans accessible even after you dismiss a toast. You can also click the planner node or the
**Planner** button in the project header at any time.

Ask why a task is needed or request a change such as "Split the authentication work into smaller
tasks and postpone the reporting dashboard." The planner receives the brief, conversation, and
current tasks, including your manual edits. Discussion can leave tasks unchanged; revisions update
the draft for review. The conversation is saved with the project and survives refreshes and server
restarts.

While the planner is responding, wait before editing or approving tasks. Failed attempts keep the
saved draft and conversation; unresolved questions stay blocked until answered. **Approve plan**
remains the step that starts work; chatting does not approve it.

Use **Download plan .md** to save the current milestones, tasks, acceptance criteria, and task
dependencies as a Markdown file. The download reflects the latest saved edits.

## Screens

| Screen      | What you do there                                                                        |
| ----------- | ---------------------------------------------------------------------------------------- |
| Projects    | All projects, progress, pause or resume each one                                         |
| New project | Write the brief, attach docs, pick a GitHub repo or local folder, rules                  |
| Canvas      | The live workflow: who is working on what, what is waiting on you; click a node for more |
| Tasks       | Every task by milestone and status, its timeline, issue and PR; add or cancel tasks      |
| Decisions   | Questions and held PRs, with options, a recommendation and a note for the agent          |
| Staff       | Your own agents: role, model from any provider, API key, Markdown instructions; projects |
| Settings    | GitHub status, providers, Telegram; per project: team, tests, merge rules                |
| Terminal    | A shell on the server machine; sign in to Claude, Codex or Gemini from the browser       |

## Terminal

The **Terminal** item in the rail (or <kbd>Ctrl</kbd>+<kbd>`</kbd>) opens a shell on the machine that
runs the server, in a panel at the bottom of the app. It runs your login shell (`$SHELL -l`) in your
home directory, as the user running the server. Shells keep running while you move around the app or
hide the panel; closing a tab ends its shell. Up to 5 can be open at once.

Signing in to the agent providers from the browser:

- **Sign in to Claude** opens a tab and runs `claude`. Finish its first-run questions, type `/login`
  and follow the link it prints.
- **Sign in to Codex** opens a tab and runs `codex login`.
- **Sign in to Gemini** opens a tab and runs Antigravity CLI (`agy`). Follow its sign-in flow.
  Install Antigravity CLI on the server first (see Requirements).

Provider logins are stored on the server machine, which is where agents run.

Security model. The terminal is a shell over the web, and Control Room has no login, so:

- It is on only while the server listens on a loopback address (`HOST=127.0.0.1`, the default).
  With any other `HOST` it is off unless you set `ENABLE_TERMINAL=1`; then anyone who can reach the
  port gets a shell. `ENABLE_TERMINAL=0` turns it off everywhere.
- The WebSocket (`/api/terminal`) only opens for a loopback `Origin` and `Host`, so a website you
  visit can't connect to it (cross-site WebSocket hijacking) and a hostile domain pointed at
  127.0.0.1 can't either (DNS rebinding). With `ENABLE_TERMINAL=1` on a non-loopback `HOST`, the
  `Origin` must match the `Host` instead.
- The shell doesn't get `GITHUB_TOKEN` or `TELEGRAM_BOT_TOKEN`.

To use it from another machine, prefer an SSH tunnel (`ssh -L 4317:127.0.0.1:4317 server`) over
`ENABLE_TERMINAL=1`.

Protocol: JSON text frames. The browser sends `{type:'input', data}` and
`{type:'resize', cols, rows}`; the server sends `ready`, `output`, `exit` and `error`
([`packages/shared/src/terminal.ts`](packages/shared/src/terminal.ts)). `GET /api/terminal/status`
returns `{enabled, reason?}`.

## Telegram

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Send your bot any message, then open `https://api.telegram.org/bot<token>/getUpdates` and copy
   `message.chat.id`.
3. Enter both in Settings (or `.env`) and press **Send a test message**.

Each new decision arrives with one button per option; pressing one answers it. The bot also tells
you when a plan is ready, a plan failed, an account ran out of usage or a project is done. It polls
Telegram, so the server needs no public address. Button presses from other chats are ignored.

## Configuration

All settings are in [`.env.example`](.env.example). Never commit `.env`.

## Scripts

| Script              | What it does                            |
| ------------------- | --------------------------------------- |
| `npm run dev`       | Server (watch mode) + web dev server    |
| `npm run build`     | Production build of the web app         |
| `npm start`         | Server; also serves the built web app   |
| `npm run lint`      | ESLint                                  |
| `npm run format`    | Prettier (write)                        |
| `npm run typecheck` | TypeScript in every workspace           |
| `npm test`          | Vitest (shared, server, web)            |
| `npm run check`     | Format check + lint + typecheck + tests |

## Layout

```
apps/server      Fastify API, SQLite store, GitHub client, agents, dispatcher, merge gate, Telegram
apps/web         React + Vite + React Flow UI
packages/shared  Types and defaults shared by server and web
docs/            Agents, providers and the roadmap for other models
```

## Roadmap

Agents run on Claude, Codex or Gemini with the machine's login, or, through
[Staff](docs/agents.md#staff-your-own-agents-on-any-model), on any model behind an OpenAI-compatible
API key (OpenRouter, NVIDIA Build, OpenAI, Groq, Together, local Ollama, …). Next: model fallbacks.
Details in [docs/agents.md](docs/agents.md).
