import type { UsageLimit } from '@control-room/shared';
import type { Config } from './config';
import type { EngineHooks } from './context';
import type { Store } from './db/store';
import { createGitHub, Tracker, type GitHubClient } from './github';
import { createProviders, type ProviderRegistry } from './providers';
import type { Secrets } from './lib/secrets';
import { AgentRunner } from './agents/runner';
import { Planner } from './agents/planner';
import { Workspace } from './agents/workspace';
import { Pipeline } from './agents/pipeline';
import { MergeGate } from './workflow/merge-gate';
import { Dispatcher } from './workflow/dispatcher';
import { DecisionHandler } from './workflow/decision-handler';

/** Wires the workflow together. Tests pass their own GitHub client and providers. */
export function createEngine(
  config: Config,
  store: Store,
  deps: { github?: GitHubClient; providers?: ProviderRegistry; secrets?: Secrets } = {},
) {
  const github = deps.github ?? createGitHub(config);
  const providers = deps.providers ?? createProviders();
  const tracker = new Tracker(store, github);
  const workspace = new Workspace(config.dataDir, github);
  const runner = new AgentRunner(store, providers, config, deps.secrets);
  const planner = new Planner(store, runner, workspace, tracker);
  const pipeline = new Pipeline(store, runner, workspace, tracker, github);
  const gate = new MergeGate(store, github, tracker, config.CI_WAIT_TIMEOUT_MS);
  pipeline.onApproved = (task, review) => gate.handle(task, review);
  const decisions = new DecisionHandler(store, tracker, github, gate);
  const dispatcher = new Dispatcher(store, runner, pipeline, gate, config.DISPATCH_INTERVAL_MS);
  const deleting = new Set<string>();
  const actions = new Map<string, Set<Promise<unknown>>>();
  const track = <T>(projectId: string, action: () => Promise<T>): Promise<T> => {
    // Covers callers that skip the HTTP guard (e.g. Telegram answers) once deletion has started.
    if (deleting.has(projectId))
      throw Object.assign(new Error('Project deletion is in progress'), { statusCode: 409 });
    const pending = action();
    const projectActions = actions.get(projectId) ?? new Set<Promise<unknown>>();
    actions.set(projectId, projectActions);
    projectActions.add(pending);
    const finish = () => {
      projectActions.delete(pending);
      if (!projectActions.size) actions.delete(projectId);
    };
    void pending.then(finish, finish);
    return pending;
  };

  /** A planner turn; afterwards an auto planner that Staff replaced meanwhile leaves the team. */
  const plannerTurn = (projectId: string, turn: () => Promise<void>) =>
    track(projectId, async () => {
      try {
        await turn();
      } finally {
        dispatcher.retireReplaced(projectId);
      }
    });

  dispatcher.resumePlanner = (projectId) => {
    const turn = planner.stoppedTurn(projectId);
    if (turn) void plannerTurn(projectId, turn).catch((e) => console.error(`planner ${projectId}:`, e));
  };

  const hooks: EngineHooks = {
    generatePlan: (projectId) => plannerTurn(projectId, () => planner.generate(projectId)),
    discussPlan: (projectId) => plannerTurn(projectId, () => planner.discuss(projectId)),
    replyToPlan: (projectId) => plannerTurn(projectId, () => planner.reply(projectId)),
    approvePlan: (projectId) =>
      track(projectId, async () => {
        await planner.approve(projectId);
        dispatcher.kick();
      }),
    onDecisionAnswered: (decisionId) =>
      track(store.getDecision(decisionId)!.projectId, async () => {
        await decisions.apply(decisionId);
        dispatcher.kick();
      }),
    onProjectResumed: () => dispatcher.kick(),
    createIssueForTask: (taskId) =>
      track(store.getTask(taskId)!.projectId, () => tracker.publishTask(taskId)),
    isProjectDeleting: (projectId) => deleting.has(projectId),
    isAgentBusy: (agentId) => dispatcher.isBusy(agentId),
    usageLimits: (projectId) => {
      const project = store.getProject(projectId);
      const byId = new Map<string, UsageLimit>();
      if (!project || project.status === 'done') return [];
      const active = project.status === 'active';
      if (active && !project.running) return [];
      for (const agent of store.listAgents(projectId)) {
        // Only agents the limit holds up: planners work before approval, the others after it, and
        // one that is still running or waiting for your answer isn't waiting for the limit.
        const held = agent.role === 'planner' ? !active : active && agent.status !== 'waiting';
        const limit = held && agent.status !== 'working' ? runner.limitFor(project, agent) : null;
        if (!limit) continue;
        const entry = byId.get(limit.id) ?? { ...limit, agentIds: [] };
        entry.agentIds.push(agent.id);
        byId.set(limit.id, entry);
      }
      return [...byId.values()];
    },
    retryUsageLimit: (limitId) => {
      runner.limits.retry(limitId);
      dispatcher.kick();
    },
    deleteProject: async (projectId) => {
      deleting.add(projectId);
      store.updateProject(projectId, { running: false });
      try {
        runner.cancelProject(projectId);
        await dispatcher.cancelProject(projectId);
        await runner.waitProject(projectId);
        // Actions that started before `deleting` was set may still be running, so wait until none are left.
        for (let left = actions.get(projectId); left?.size; left = actions.get(projectId))
          await Promise.allSettled([...left]);
        await workspace.removeProject(projectId);
        store.deleteProject(projectId);
      } finally {
        if (store.getProject(projectId)) store.updateProject(projectId, { running: false });
        deleting.delete(projectId);
        dispatcher.releaseProject(projectId);
      }
    },
    stopPlanner: async (projectId) => {
      // There can briefly be two planners (an auto one finishing after Staff took over): stop both.
      const planners = store.listAgents(projectId).filter((a) => a.role === 'planner');
      for (const a of planners) runner.cancel(a.id);
      await Promise.all(planners.map((a) => runner.wait(a.id)));
    },
    cancelTask: (taskId) =>
      track(store.getTask(taskId)!.projectId, async () => {
        const task = store.getTask(taskId)!;
        const project = store.getProject(task.projectId)!;
        // Reserve cancellation before awaiting cleanup, so the dispatcher cannot restart this task.
        store.updateTask(task.id, { status: 'cancelled', resumeStatus: null });
        const activeAgents = store.listAgents(project.id).filter((a) => a.currentTaskId === task.id);
        for (const agent of activeAgents) runner.cancel(agent.id);
        await dispatcher.cancelTask(task.id);
        await Promise.all(activeAgents.map((a) => runner.wait(a.id)));
        await gate.wait(task.id);
        // An already-sent merge request can complete while cancellation is waiting.
        if (store.getTask(task.id)?.status === 'done') return;
        for (const d of store.listDecisions({ projectId: project.id, status: 'open' })) {
          if (d.taskId === task.id) store.cancelDecision(d.id);
        }
        for (const a of store.listAgents(project.id)) {
          if (a.currentTaskId === task.id && a.status === 'waiting') {
            store.updateAgent(a.id, { status: 'idle', currentTaskId: null, activity: '' });
          }
        }
        const fresh = store.getTask(task.id)!;
        if (fresh.prNumber)
          await github.closePullRequest(project.repo, fresh.prNumber).catch(() => undefined);
        await tracker.setStatus(task.id, 'cancelled', { resumeStatus: null });
        store.addEvent({
          projectId: project.id,
          taskId: task.id,
          type: 'task.cancelled',
          message: `You cancelled ${task.title}`,
        });
        dispatcher.kick();
      }),
  };

  return {
    hooks,
    github,
    tracker,
    workspace,
    runner,
    planner,
    pipeline,
    gate,
    decisions,
    dispatcher,
    start() {
      dispatcher.start();
    },
    async stop() {
      await dispatcher.stop();
      for (const project of store.listProjects()) await runner.waitProject(project.id);
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;
