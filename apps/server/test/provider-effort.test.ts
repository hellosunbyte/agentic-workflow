import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeProvider } from '../src/providers/claude';
import { CodexProvider } from '../src/providers/codex';
import { AgentRunner } from '../src/agents/runner';
import type { AgentRunRequest } from '../src/providers';
import { ensureTeam } from '../src/services/team';
import { testContext } from './helpers';

const mocks = vi.hoisted(() => ({ query: vi.fn(), startThread: vi.fn(), run: vi.fn() }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: mocks.query }));
vi.mock('@openai/codex-sdk', () => ({
  Codex: class {
    startThread = mocks.startThread;
  },
}));

const request: AgentRunRequest = {
  role: 'reviewer',
  systemPrompt: 'Review',
  prompt: 'Check it',
  cwd: '/tmp',
  access: 'read-only',
  model: 'opus',
  effort: 'xhigh',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockImplementation(async function* () {
    yield { type: 'result', subtype: 'success', result: 'Done', total_cost_usd: 0, modelUsage: {} };
  });
  mocks.startThread.mockReturnValue({ run: mocks.run });
  mocks.run.mockResolvedValue({ finalResponse: 'Done', items: [], usage: {} });
});

describe('Provider thinking effort', () => {
  it('passes effort to Claude SDK options', async () => {
    await new ClaudeProvider().run(request);
    expect(mocks.query).toHaveBeenCalledWith(
      expect.objectContaining({ options: expect.objectContaining({ model: 'opus', effort: 'xhigh' }) }),
    );
  });

  it('passes effort to Codex thread options', async () => {
    await new CodexProvider().run({ ...request, model: 'gpt-6.2-sol', effort: 'max' });
    expect(mocks.startThread).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gpt-6.2-sol', modelReasoningEffort: 'max' }),
    );
  });

  it("forwards a role's saved model and effort through the runner", async () => {
    const ctx = testContext();
    const project = ctx.store.createProject({
      name: 'Effort',
      brief: 'Review it',
      repo: 'me/repo',
      settings: {
        providers: { reviewer: { provider: 'claude', model: 'opus', effort: 'xhigh' } },
      },
    });
    ensureTeam(ctx.store, project);
    const run = vi
      .fn()
      .mockResolvedValue({ text: 'Done', costUsd: 0, inputTokens: 0, outputTokens: 0, costEstimated: false });
    const runner = new AgentRunner(ctx.store, () => ({ id: 'claude', run }), ctx.config);
    const agent = ctx.store.listAgents(project.id).find((item) => item.role === 'reviewer')!;
    await runner.run(agent, {
      taskId: null,
      systemPrompt: 'Review',
      prompt: 'Check it',
      cwd: '/tmp',
      access: 'read-only',
      activity: 'Reviewing',
    });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ model: 'opus', effort: 'xhigh' }));
  });
});
