import { describe, expect, it, vi } from 'vitest';
import { OctokitGitHub } from '../src/github/octokit';
import { FakeGitHub, Tracker } from '../src/github';
import { MergeGate } from '../src/workflow/merge-gate';
import { testContext } from './helpers';

const pulls = vi.hoisted(() => ({ merge: vi.fn(), get: vi.fn() }));
vi.mock('@octokit/rest', () => ({
  Octokit: class {
    pulls = pulls;
  },
}));

describe('merge failure routing', () => {
  it('holds permission failures even when the PR also has conflicts', async () => {
    pulls.merge.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }));
    pulls.get.mockResolvedValue({ data: { mergeable: false, mergeable_state: 'dirty' } });
    expect(await new OctokitGitHub('test').mergePullRequest('me/repo', 1, 'Title')).toMatchObject({
      merged: false,
      needsYou: true,
    });
  });

  it.each([
    ['dirty', false, false],
    ['blocked', false, true],
    ['unknown', null, true],
  ])('routes %s merge state correctly', async (state, mergeable, needsYou) => {
    pulls.merge.mockRejectedValue(Object.assign(new Error('Cannot merge'), { status: 405 }));
    pulls.get.mockResolvedValue({ data: { mergeable, mergeable_state: state } });
    expect(await new OctokitGitHub('test').mergePullRequest('me/repo', 1, 'Title')).toMatchObject({
      merged: false,
      needsYou,
    });
  });

  it('caps repeated confirmed conflicts', async () => {
    const { store, config } = testContext();
    const project = store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    const task = store.createTask({ projectId: project.id, title: 'T', status: 'review' });
    store.updateTask(task.id, { prNumber: 1 });
    const github = new FakeGitHub(config.dataDir);
    vi.spyOn(github, 'mergePullRequest').mockResolvedValue({ merged: false, message: 'Conflict' });
    const gate = new MergeGate(store, github, new Tracker(store, github));
    await gate.merge(store.getTask(task.id)!, 'auto');
    expect(store.getTask(task.id)!.status).toBe('ready');
    await gate.merge(store.getTask(task.id)!, 'auto');
    expect(store.getTask(task.id)!.status).toBe('waiting');
    expect(store.listDecisions({ status: 'open' })).toHaveLength(1);
  });
});
