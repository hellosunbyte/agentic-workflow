import { describe, expect, it, vi } from 'vitest';
import { Workspace } from '../src/agents/workspace';
import { FakeGitHub } from '../src/github';
import { git } from '../src/lib/git';
import { testContext } from './helpers';

describe('stopping git work', () => {
  it('kills a running git process when aborted', async () => {
    const controller = new AbortController();
    // Waits on stdin forever, like a fetch on a dead connection.
    const running = git(['hash-object', '--stdin'], undefined, { signal: controller.signal });
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('stops waiting for the repo lock when aborted', async () => {
    const { store, config } = testContext();
    const project = store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
    const github = new FakeGitHub(config.dataDir);
    vi.spyOn(github, 'cloneUrl').mockReturnValue(new Promise(() => undefined));
    const workspace = new Workspace(config.dataDir, github);
    void workspace.sync(project).catch(() => undefined);
    const controller = new AbortController();
    const waiting = workspace.sync(project, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  });
});
