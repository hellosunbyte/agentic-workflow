import type { Store } from './db/store';
import { ensureTeam } from './services/team';

const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();

/**
 * Sample project matching the approved prototype ("Skyrunner web port").
 * Loaded with DEMO_SEED=1 on an empty database. It is a snapshot of a project mid-flight and starts
 * paused: its issues don't exist on any GitHub. To watch agents work, create a new project with
 * GITHUB_MODE=fake and AGENT_PROVIDER_OVERRIDE=mock.
 */
export function seedDemo(store: Store): string {
  const brief =
    'Port Skyrunner, my 2014 C++ platformer for Windows, to the browser. It uses DirectX 9, SDL for input and ' +
    'audio, and saves to local files. Use Emscripten + WebGL2, keep the download under 40 MB, and keep the ' +
    'gameplay exactly like the original.';
  const p = store.createProject({
    name: 'Skyrunner web port',
    brief,
    repo: 'you/skyrunner',
    settings: { testCommand: 'npx playwright test' },
  });
  ensureTeam(store, p);
  store.updateProject(p.id, { status: 'active', running: false });

  const agents = store.listAgents(p.id);
  const byName = (n: string) => agents.find((a) => a.name === n)!;
  const [atlas, nova, rio, kai, vera, sage] = ['Atlas', 'Nova', 'Rio', 'Kai', 'Vera', 'Sage'].map(byName) as [
    ReturnType<typeof byName>,
    ReturnType<typeof byName>,
    ReturnType<typeof byName>,
    ReturnType<typeof byName>,
    ReturnType<typeof byName>,
    ReturnType<typeof byName>,
  ];

  const m = [
    'Engine runs in the browser',
    'Playable level 1',
    'All levels and saves',
    'Polish and launch',
  ].map((title, i) => store.createMilestone(p.id, title, i));

  let issue = 40;
  const task = (
    title: string,
    status: Parameters<Store['createTask']>[0]['status'],
    ms: number,
    extra: Parameters<Store['updateTask']>[1] = {},
  ) => {
    const t = store.createTask({
      projectId: p.id,
      milestoneId: m[ms]!.id,
      title,
      body: /[.?!]$/.test(title) ? title : `${title}.`,
      acceptanceCriteria: ['Matches the original game', 'Runs in Chrome, Firefox and Safari'],
      status,
    });
    return store.updateTask(t.id, { issueNumber: issue++, ...extra });
  };

  // Milestone 1: done
  for (const title of [
    'Emscripten build of the core',
    'SDL shim for the browser',
    'Asset loader over fetch',
  ]) {
    const t = task(title, 'done', 0, { prNumber: issue + 100, branch: `task/${issue}` });
    store.addTimeline(t.id, 'Coding', 'Coded in 50 min');
    store.addTimeline(t.id, 'QA tests', 'All checks passed');
    store.addTimeline(t.id, 'Review', 'Sage approved');
    store.addTimeline(t.id, 'Merged', 'Auto-merged');
  }

  // Milestone 2: in flight
  const t21 = task('WebGL2 sprite batcher', 'coding', 1, {
    issueNumber: 21,
    assigneeId: nova.id,
    branch: 'task/21-sprite-batcher',
  });
  store.addTimeline(t21.id, 'Coding', 'Nova started · 6 files changed so far');
  const t19 = task('Music: drop MIDI or convert to OGG?', 'waiting', 1, {
    issueNumber: 19,
    assigneeId: rio.id,
    resumeStatus: 'coding',
    branch: 'task/19-music',
  });
  store.addTimeline(t19.id, 'Coding', 'Rio paused: needs your decision');
  const t24 = task('Save slots on IndexedDB', 'coding', 1, {
    issueNumber: 24,
    assigneeId: kai.id,
    branch: 'task/24-save-slots',
  });
  store.addTimeline(t24.id, 'Coding', 'Kai started');
  const t31 = task('Level 1 collision fixes', 'qa', 1, {
    issueNumber: 31,
    assigneeId: kai.id,
    prNumber: 31,
    branch: 'task/31-collision',
  });
  store.addTimeline(t31.id, 'Coding', 'Coded in 1 h 10 min');
  store.addTimeline(t31.id, 'QA tests', 'Vera: 9 of 12 replays passed so far');
  const t30 = task('Keyboard + gamepad input layer', 'review', 1, {
    issueNumber: 30,
    assigneeId: rio.id,
    prNumber: 30,
    branch: 'task/30-input',
  });
  store.addTimeline(t30.id, 'Coding', 'Coded in 2 h 5 min');
  store.addTimeline(t30.id, 'QA tests', 'Vera: 12 of 12 passed');
  store.addTimeline(t30.id, 'Review', 'Sage is reviewing');
  const t27 = task('Build config: enable WASM SIMD', 'waiting', 1, {
    issueNumber: 27,
    assigneeId: nova.id,
    resumeStatus: 'review',
    prNumber: 27,
    branch: 'task/27-simd',
  });
  store.addTimeline(t27.id, 'Coding', 'Coded in 40 min');
  store.addTimeline(t27.id, 'QA tests', 'All checks passed');
  store.addTimeline(t27.id, 'Review', 'Sage approved · held: build config changes need you');
  const t29 = task('Fixed physics timestep', 'done', 1, {
    issueNumber: 29,
    assigneeId: nova.id,
    prNumber: 29,
  });
  store.addTimeline(t29.id, 'Coding', 'Coded in 35 min');
  store.addTimeline(t29.id, 'QA tests', 'All checks passed');
  store.addTimeline(t29.id, 'Review', 'Sage approved');
  store.addTimeline(t29.id, 'Merged', 'Auto-merged');
  task('Texture atlas packer', 'ready', 1, { dependsOn: [t24.id] });
  task('Pause menu overlay', 'ready', 1);

  for (const title of ['Level 2–5 data', 'Level editor port', 'Save migration from desktop'])
    task(title, 'ready', 2);
  for (const title of ['Loading screen', 'Mobile touch controls', 'Launch checklist'])
    task(title, 'ready', 3);

  store.updateAgent(atlas.id, {
    status: 'idle',
    focus: 'Milestones, task list, who works on what',
    activity: 'Waiting for Milestone 2 to reach 80%',
  });
  store.updateAgent(nova.id, {
    status: 'working',
    focus: 'Renderer, game loop',
    currentTaskId: t21.id,
    activity: `#${t21.issueNumber} WebGL2 sprite batcher`,
  });
  store.updateAgent(rio.id, {
    status: 'waiting',
    focus: 'Input, audio',
    currentTaskId: t19.id,
    activity: `#${t19.issueNumber} needs your call on music`,
  });
  store.updateAgent(kai.id, {
    status: 'working',
    focus: 'Save system, asset pipeline',
    currentTaskId: t24.id,
    activity: `#${t24.issueNumber} Save slots on IndexedDB`,
  });
  store.updateAgent(vera.id, {
    status: 'working',
    focus: 'Browser test harness',
    currentTaskId: t31.id,
    activity: 'Testing PR #31 · 9 / 12',
  });
  store.updateAgent(sage.id, {
    status: 'working',
    focus: 'Code review on every PR',
    currentTaskId: t30.id,
    activity: 'Reviewing PR #30',
  });

  store.createDecision({
    projectId: p.id,
    taskId: t19.id,
    agentId: rio.id,
    kind: 'question',
    from: 'Rio',
    ref: `task #${t19.issueNumber}`,
    title: 'Drop the MIDI music or convert it to OGG?',
    context:
      'The original plays 14 MIDI tracks through the Windows synth. Browsers can’t play MIDI on their own.',
    options: [
      {
        label: 'Convert every track to OGG',
        detail: 'Sounds the same everywhere. About 9 MB bigger download.',
        action: 'answer',
      },
      {
        label: 'Ship a small MIDI player',
        detail: 'Small download, but music sounds different.',
        action: 'answer',
      },
      { label: 'No music for now', detail: 'Unblocks the work; revisit in Milestone 4.', action: 'answer' },
    ],
    recommended: 0,
  });
  store.createDecision({
    projectId: p.id,
    taskId: t27.id,
    agentId: nova.id,
    kind: 'merge',
    from: 'Merge gate',
    ref: 'PR #27',
    title: 'Approve PR #27: turn on WebAssembly SIMD?',
    context: 'Tests pass and Sage approved. It changes the build config, so your rules hold it for you.',
    options: [
      {
        label: 'Approve and merge',
        detail: 'Older Safari versions would not load the game.',
        action: 'merge',
      },
      {
        label: 'Request changes',
        detail: 'Sends it back to Nova with your note (e.g. add a non-SIMD fallback build).',
        action: 'request_changes',
      },
      { label: 'Close the PR', detail: 'Drops the change and closes the task.', action: 'close_pr' },
    ],
    recommended: 1,
  });
  store.createDecision({
    projectId: p.id,
    taskId: null,
    agentId: atlas.id,
    kind: 'question',
    from: 'Atlas',
    ref: 'Milestone 3',
    title: 'Keep the level editor in v1?',
    context: 'Porting the editor adds about 9 tasks and touches the save system Kai is building.',
    options: [
      { label: 'Keep it in v1', detail: 'Adds 9 tasks to Milestone 3.', action: 'answer' },
      { label: 'Move it after launch', detail: 'Filed for later; nothing lost.', action: 'answer' },
      { label: 'Cut it', detail: 'Closes the related tasks.', action: 'answer' },
    ],
    recommended: 1,
  });

  const runs: [typeof atlas, number][] = [
    [atlas, 50],
    [nova, 40],
    [rio, 30],
    [kai, 20],
    [vera, 10],
    [sage, 5],
  ];
  for (const [a, minAgo] of runs) {
    const r = store.startRun({
      projectId: p.id,
      agentId: a.id,
      taskId: null,
      role: a.role,
      provider: 'claude',
      model: '',
    });
    store.db.prepare('UPDATE runs SET started_at = ? WHERE id = ?').run(ago(minAgo), r.id);
    store.finishRun(r.id, {
      status: 'ok',
      inputTokens: 0,
      outputTokens: 0,
      summary: 'Sample run',
    });
  }

  const log: [typeof atlas | null, string][] = [
    [atlas, 'Planner turned the brief into 4 milestones'],
    [atlas, 'Created 9 tasks for Milestone 2'],
    [kai, 'PR #31 collision fixes sent to QA'],
    [rio, 'PR #30 input layer passed QA, now in review'],
    [sage, 'Approved PR #27 (held for you: build config)'],
    [null, 'Merge gate held PR #27: build config changed'],
    [rio, 'Paused #19 and asked you'],
    [nova, 'PR #29 physics fix auto-merged'],
    [vera, 'Found 1 visual diff on level 1-3 in Safari'],
  ];
  for (const [a, message] of log)
    store.addEvent({ projectId: p.id, agentId: a?.id ?? null, type: 'demo', message });

  return p.id;
}
