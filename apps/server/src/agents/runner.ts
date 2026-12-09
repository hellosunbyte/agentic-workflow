import { startOfWeek, type Agent, type ProviderChoice, type Project } from '@control-room/shared';
import type { Config } from '../config';
import type { Store } from '../db/store';
import type { AgentRunResult, ProviderRegistry } from '../providers';

export class BudgetExceededError extends Error {}

/**
 * Runs one agent turn through its provider: records the run and its cost, keeps the
 * agent's activity line fresh, and makes runs cancellable (pause, shutdown).
 */
export class AgentRunner {
  private active = new Map<string, AbortController>();

  constructor(
    private store: Store,
    private providers: ProviderRegistry,
    private config: Config,
  ) {}

  providerFor(project: Project, role: Agent['role']): ProviderChoice {
    const override = this.config.AGENT_PROVIDER_OVERRIDE;
    return override ? { provider: override } : project.settings.providers[role];
  }

  remainingBudget(project: Project): number {
    const spent = this.store.spendSince(startOfWeek().toISOString(), project.id);
    return Math.max(0, project.settings.weeklyBudgetUsd - spent);
  }

  isBusy(agentId: string) {
    return this.active.has(agentId);
  }

  cancel(agentId: string) {
    this.active.get(agentId)?.abort();
  }

  cancelProject(projectId: string) {
    for (const a of this.store.listAgents(projectId)) this.cancel(a.id);
  }

  cancelAll() {
    for (const c of this.active.values()) c.abort();
  }

  async run(
    agent: Agent,
    input: {
      taskId: string | null;
      systemPrompt: string;
      prompt: string;
      cwd: string;
      access: 'read-only' | 'write';
      activity: string;
    },
  ): Promise<AgentRunResult> {
    const project = this.store.getProject(agent.projectId)!;
    const remaining = this.remainingBudget(project);
    if (remaining <= 0)
      throw new BudgetExceededError(`Weekly budget of $${project.settings.weeklyBudgetUsd} reached`);

    const choice = this.providerFor(project, agent.role);
    const provider = this.providers(choice.provider);
    const run = this.store.startRun({
      projectId: project.id,
      agentId: agent.id,
      taskId: input.taskId,
      role: agent.role,
      provider: choice.provider,
      model: choice.model ?? '',
    });
    const controller = new AbortController();
    this.active.set(agent.id, controller);
    this.store.updateAgent(agent.id, {
      status: 'working',
      activity: input.activity,
      currentTaskId: input.taskId,
    });

    let lastProgress = 0;
    try {
      const result = await provider.run({
        role: agent.role,
        systemPrompt: input.systemPrompt,
        prompt: input.prompt,
        cwd: input.cwd,
        model: choice.model,
        effort: choice.effort,
        access: input.access,
        signal: controller.signal,
        maxBudgetUsd: remaining,
        onProgress: (line) => {
          if (controller.signal.aborted || this.active.get(agent.id) !== controller) return;
          // Keep the canvas fresh without flooding the event log.
          if (Date.now() - lastProgress < 3000) return;
          lastProgress = Date.now();
          this.store.updateAgent(agent.id, { activity: `${input.activity} · ${line}`.slice(0, 240) });
          this.store.addEvent({
            projectId: project.id,
            agentId: agent.id,
            taskId: input.taskId,
            type: 'agent.progress',
            message: `${agent.name}: ${line}`,
          });
        },
      });
      if (controller.signal.aborted) {
        throw Object.assign(new Error('Agent run cancelled'), {
          costUsd: result.costUsd,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
        });
      }
      this.store.finishRun(run.id, {
        status: 'ok',
        costUsd: result.costUsd,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        summary: result.text,
      });
      return result;
    } catch (e) {
      const cost = Number((e as { costUsd?: number }).costUsd ?? 0) || 0;
      this.store.finishRun(run.id, {
        status: controller.signal.aborted ? 'cancelled' : 'error',
        costUsd: cost,
        inputTokens: Number((e as { inputTokens?: number }).inputTokens ?? 0) || 0,
        outputTokens: Number((e as { outputTokens?: number }).outputTokens ?? 0) || 0,
        summary: (e as Error).message,
      });
      throw e;
    } finally {
      if (this.active.get(agent.id) === controller) this.active.delete(agent.id);
    }
  }
}
