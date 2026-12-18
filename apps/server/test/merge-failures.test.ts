import { describe, expect, it, vi } from 'vitest';
import { OctokitGitHub } from '../src/github/octokit';
import { FakeGitHub, Tracker, type GitHubClient } from '../src/github';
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

  it('recovers a pending approval after restart and times out even when GitHub is unavailable', async () => {
    const { store, config } = testContext();
    const project = store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    const task = store.createTask({ projectId: project.id, title: 'T', status: 'review' });
    const review = {
      verdict: 'approve' as const,
      summary: 'Looks good',
      comments: [],
      interfaceChange: false,
      risk: 'low' as const,
    };
    store.updateTask(task.id, { prNumber: 1 });
    const github = new FakeGitHub(config.dataDir);
    vi.spyOn(github, 'getPullRequestFiles').mockResolvedValue([]);
    const checks = vi
      .spyOn(github as GitHubClient, 'getChecks')
      .mockResolvedValue({ state: 'pending', summary: 'Queued' });
    const tracker = new Tracker(store, github);
    await new MergeGate(store, github, tracker).handle(store.getTask(task.id)!, review);
    const since = store.getTask(task.id)!.awaitingCiSince;
    expect(since).toBeTruthy();
    await new MergeGate(store, github, tracker).recheck(project.id);
    expect(store.getTask(task.id)!.awaitingCiSince).toBe(since);
    store.updateTask(task.id, { awaitingCiSince: new Date(0).toISOString() });
    checks.mockRejectedValue(new Error('Offline'));
    await new MergeGate(store, github, tracker).recheck(project.id);
    expect(store.getTask(task.id)).toMatchObject({
      status: 'waiting',
      approvedReview: null,
      awaitingCiSince: null,
    });
    expect(store.listDecisions({ status: 'open' })[0]!.context).toContain('timeout');
  });

  it('merges a long-pending approval whose CI passed while nobody was polling', async () => {
    const { store, config } = testContext();
    const project = store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    const task = store.createTask({ projectId: project.id, title: 'T', status: 'review' });
    store.updateTask(task.id, { prNumber: 1, awaitingCiSince: new Date(0).toISOString() });
    const github = new FakeGitHub(config.dataDir);
    vi.spyOn(github, 'getPullRequestFiles').mockResolvedValue([]);
    vi.spyOn(github as GitHubClient, 'getChecks').mockResolvedValue({ state: 'success', summary: 'Green' });
    const merge = vi.spyOn(github, 'mergePullRequest').mockResolvedValue({ merged: true, message: 'ok' });
    const review = {
      verdict: 'approve' as const,
      summary: 'Looks good',
      comments: [],
      interfaceChange: false,
      risk: 'low' as const,
    };
    await new MergeGate(store, github, new Tracker(store, github)).handle(store.getTask(task.id)!, review);
    expect(merge).toHaveBeenCalled();
    expect(store.getTask(task.id)!.status).toBe('done');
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
    store.updateTask(task.id, { status: 'review' });
    await gate.merge(store.getTask(task.id)!, 'auto');
    expect(store.getTask(task.id)!.status).toBe('waiting');
    expect(store.listDecisions({ status: 'open' })).toHaveLength(1);
  });

  it('counts conflict rework apart from reviewer rounds', async () => {
    const { store, config } = testContext();
    const project = store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    const task = store.createTask({ projectId: project.id, title: 'T', status: 'review' });
    store.updateTask(task.id, { prNumber: 1, reviewRounds: 1 });
    const github = new FakeGitHub(config.dataDir);
    vi.spyOn(github, 'mergePullRequest').mockResolvedValue({ merged: false, message: 'Conflict' });
    await new MergeGate(store, github, new Tracker(store, github)).merge(store.getTask(task.id)!, 'auto');
    expect(store.getTask(task.id)).toMatchObject({ status: 'ready', reviewRounds: 1, conflictRounds: 1 });
  });
});
