import { startOfWeek, type Agent, type ProviderChoice, type Project } from '@control-room/shared';
import type { Config } from '../config';
import type { Store } from '../db/store';
import { Secrets } from '../lib/secrets';
import type { AgentRunRequest, AgentRunResult, ProviderRegistry } from '../providers';

export class BudgetExceededError extends Error {}

/** How one agent's turn runs: provider and model, plus a Staff member's account and instructions. */
export interface RunSetup {
  choice: ProviderChoice;
  connection?: AgentRunRequest['connection'];
  pricing?: AgentRunRequest['pricing'];
  /** The member's Markdown instructions ('' for auto agents). */
  instructions: string;
}

/** Appends a member's own instructions after the role's; the role's output format still rules. */
export function withMemberInstructions(systemPrompt: string, name: string, instructions: string): string {
  const text = instructions.trim();
  if (!text) return systemPrompt;
  return `${systemPrompt}

## Your instructions as ${name}

These come from your Staff profile. Follow them together with the role instructions above. Where they
conflict, the role instructions and any required output format win.

${text}`;
}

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
    private secrets = new Secrets({ secretsKey: config.SECRETS_KEY, keyFile: config.secretKeyFile }),
  ) {}

  providerFor(project: Project, role: Agent['role']): ProviderChoice {
    const override = this.config.AGENT_PROVIDER_OVERRIDE;
    return override ? { provider: override } : project.settings.providers[role];
  }

  /**
   * Staff members run on their own engine, model and connection; auto agents use the project's
   * choice for their role. AGENT_PROVIDER_OVERRIDE still wins over both.
   */
  setupFor(project: Project, agent: Agent): RunSetup {
    const member = agent.staffId ? this.store.getStaff(agent.staffId) : null;
    if (!member || this.config.AGENT_PROVIDER_OVERRIDE)
      return { choice: this.providerFor(project, agent.role), instructions: member?.instructions ?? '' };

    const choice: ProviderChoice = {
      provider: member.engine,
      ...(member.model ? { model: member.model } : {}),
      ...(member.effort ? { effort: member.effort } : {}),
    };
    let connection: RunSetup['connection'];
    if (member.connectionId) {
      const c = this.store.getConnection(member.connectionId);
      if (!c) throw new Error(`${member.name}'s connection no longer exists; pick another one in Staff`);
      let apiKey: string;
      try {
        apiKey = this.secrets.decrypt(this.store.getConnectionKey(c.id));
      } catch {
        throw new Error(
          `The API key for ${c.name} can't be read (secret key changed?); enter it again in Staff`,
        );
      }
      connection = { kind: c.kind, baseUrl: c.baseUrl, apiKey };
    } else if (member.engine === 'api') {
      throw new Error(`${member.name} has no connection; pick one in Staff`);
    }
    const priced = member.pricing.inPerMTok > 0 || member.pricing.outPerMTok > 0;
    return {
      choice,
      connection,
      ...(priced ? { pricing: member.pricing } : {}),
      instructions: member.instructions,
    };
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

    const setup = this.setupFor(project, agent);
    const { choice } = setup;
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
        systemPrompt: withMemberInstructions(input.systemPrompt, agent.name, setup.instructions),
        prompt: input.prompt,
        cwd: input.cwd,
        model: choice.model,
        effort: choice.effort,
        access: input.access,
        ...(setup.connection ? { connection: setup.connection } : {}),
        ...(setup.pricing ? { pricing: setup.pricing } : {}),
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
