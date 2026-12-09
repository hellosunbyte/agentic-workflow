import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeGitHub, Tracker } from '../src/github';
import { git } from '../src/lib/git';
import { testContext } from './helpers';

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-gh-test-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('FakeGitHub', () => {
  it('accepts a PR whose changes are already present on base without an empty commit', async () => {
    const gh = new FakeGitHub(tmp());
    const repo = 'me/already-merged';
    const work = tmp();
    await git(['clone', '--quiet', await gh.cloneUrl(repo), work]);
    await git(['checkout', '-b', 'task/already-done'], work);
    const pr = await gh.createPullRequest(repo, {
      head: 'task/already-done',
      base: 'main',
      title: 'Done',
      body: '',
    });
    await git(['push', '--quiet', 'origin', 'task/already-done'], work);
    expect(await gh.mergePullRequest(repo, pr.number, 'Done')).toMatchObject({ merged: true });
    expect(gh.snapshot(repo).issues[0]!.state).toBe('closed');
  });

  it('tracks issues, labels, PRs and merges with real git', async () => {
    const gh = new FakeGitHub(tmp());
    const repo = 'me/game';
    const issue = await gh.createIssue(repo, { title: 'Do it', body: 'x', labels: ['ready'] });
    await gh.setStatusLabel(repo, issue.number, 'in-progress');
    expect(gh.snapshot(repo).issues[0]!.labels).toEqual(['in-progress']);

    const work = tmp();
    await git(['clone', '--quiet', await gh.cloneUrl(repo), work]);
    await git(['checkout', '-b', 'task/1-do-it'], work);
    fs.writeFileSync(path.join(work, 'game.js'), 'console.log(1)\n');
    await git(['add', '-A'], work);
    await git(['commit', '-m', 'Add game'], work);
    await git(['push', '--quiet', 'origin', 'task/1-do-it'], work);

    const pr = await gh.createPullRequest(repo, {
      head: 'task/1-do-it',
      base: 'main',
      title: 'Do it',
      body: '',
    });
    expect(await gh.findPullRequest(repo, 'task/1-do-it')).toEqual(pr);
    const files = await gh.getPullRequestFiles(repo, pr.number);
    expect(files).toMatchObject([{ filename: 'game.js', status: 'added', additions: 1, deletions: 0 }]);
    expect(files[0]!.patch).toContain('+console.log(1)');

    expect((await gh.mergePullRequest(repo, pr.number, 'Do it')).merged).toBe(true);
    const log = await git(['log', '--oneline', 'main'], await gh.cloneUrl(repo));
    expect(log).toContain(`Do it (#${pr.number})`);
  });
});

describe('Tracker', () => {
  it('publishes a plan in dependency order with ready labels', async () => {
    const { store } = testContext();
    const gh = new FakeGitHub(tmp());
    const p = store.createProject({ name: 'X', brief: 'b', repo: 'me/x' });
    const b = store.createTask({ projectId: p.id, title: 'B' });
    const a = store.createTask({ projectId: p.id, title: 'A' });
    store.updateTask(b.id, { dependsOn: [a.id] });

    const tracker = new Tracker(store, gh);
    expect(await tracker.publishPlan(p.id)).toBe(2);
    const issues = gh.snapshot('me/x').issues;
    expect(issues.map((i) => i.title)).toEqual(['A', 'B']);
    expect(issues[1]!.body).toContain('Depends on #1');
    expect(store.getTask(b.id)!.status).toBe('ready');

    await tracker.setStatus(a.id, 'done');
    expect(gh.snapshot('me/x').issues[0]).toMatchObject({ labels: ['done'], state: 'closed' });
  });

  it('logs GitHub failures as events instead of throwing', async () => {
    const { store } = testContext();
    const p = store.createProject({ name: 'X', brief: 'b', repo: 'me/x' });
    const t = store.createTask({ projectId: p.id, title: 'A', status: 'ready' });
    store.updateTask(t.id, { issueNumber: 99 });
    const tracker = new Tracker(store, new FakeGitHub(tmp()));
    await tracker.setStatus(t.id, 'coding');
    expect(store.getTask(t.id)!.status).toBe('coding');
    expect(store.listEvents(p.id).some((e) => e.type === 'github.error')).toBe(true);
  });
});
