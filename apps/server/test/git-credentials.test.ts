import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Workspace } from '../src/agents/workspace';
import { FakeGitHub } from '../src/github';
import { actAs, type AgentIdentities, type Bot } from '../src/github/apps';
import { git } from '../src/lib/git';
import { testContext } from './helpers';

/** Tokens the server below accepts, and which of them may push. */
const tokens: Record<string, { push: boolean }> = {
  'shared-secret': { push: true },
  'bot-secret': { push: true },
  'weak-secret': { push: false },
};
const pushes: string[] = [];
let root: string;
let server: http.Server;
let port: number;

/** Git over HTTP like github.com: every request needs a token. */
beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-git-http-'));
  server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const basic = Buffer.from((req.headers.authorization ?? '').replace('Basic ', ''), 'base64').toString();
    const token = basic.split(':')[1] ?? '';
    if (!tokens[token]) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' }).end();
      return;
    }
    const pushing = url.pathname.endsWith('git-receive-pack') || url.search.includes('git-receive-pack');
    if (pushing && !tokens[token].push) {
      res.writeHead(403).end();
      return;
    }
    if (pushing && req.method === 'POST') pushes.push(token);
    const child = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'agent',
        REQUEST_METHOD: req.method!,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        HTTP_GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      },
    });
    req.pipe(child.stdin);
    const out: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.on('close', () => {
      const all = Buffer.concat(out);
      const end = all.indexOf('\r\n\r\n');
      for (const line of all.subarray(0, end).toString().split('\r\n')) {
        const [name, value] = line.split(': ') as [string, string];
        if (name === 'Status') res.statusCode = parseInt(value);
        else res.setHeader(name, value);
      }
      res.end(all.subarray(end + 4));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const urlFor = (token: string, repo: string) =>
  `http://x-access-token:${token}@127.0.0.1:${port}/${repo}.git`;

async function setup(repo: string) {
  const bare = path.join(root, `${repo}.git`);
  const seed = fs.mkdtempSync(path.join(root, 'seed-'));
  await git(['init', '--quiet', '--bare', '-b', 'main', bare]);
  await git(['init', '--quiet', '-b', 'main', seed]);
  await git(['commit', '--quiet', '--allow-empty', '-m', 'start'], seed);
  await git(['push', '--quiet', bare, 'main'], seed);

  const { config, store } = testContext({
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'cr-git-creds-')),
  });
  const github = new FakeGitHub(config.dataDir);
  vi.spyOn(github, 'cloneUrl').mockResolvedValue(urlFor('shared-secret', repo));
  const project = store.createProject({ name: 'P', brief: 'B', repo });
  const agent = store.createAgent({ projectId: project.id, role: 'developer', name: 'Nova' });
  const workspace = new Workspace(config.dataDir, github);
  pushes.length = 0;
  return { bare, config, project, agent, workspace };
}

/** Every file git keeps for the project, so a token saved anywhere is found. */
function savedText(dir: string): string {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'latin1'))
    .join('\n');
}

const asBot = (token: string, repo: string): Bot['git'] => ({
  name: 'Nova',
  email: 'nova@bots.test',
  pushUrl: urlFor(token, repo),
});

describe('git credentials', () => {
  it('clones, fetches and pushes with tokens that are never saved', async () => {
    const { bare, config, project, workspace } = await setup('me/repo');
    const first = await workspace.worktree(project, 'task/1');
    fs.writeFileSync(path.join(first, 'a.txt'), 'a');
    await workspace.commitAndPush(project, first, 'task/1', 'as shared');
    const again = await workspace.worktree(project, 'task/1');
    fs.writeFileSync(path.join(again, 'b.txt'), 'b');
    await workspace.commitAndPush(
      project,
      again,
      'task/1',
      'as bot',
      undefined,
      asBot('bot-secret', 'me/repo'),
    );

    expect(pushes).toEqual(['shared-secret', 'bot-secret']);
    expect(await git(['log', '--format=%s', 'task/1'], bare)).toBe('as bot\nas shared\nstart');
    const saved = savedText(path.join(config.dataDir, 'repos'));
    expect(saved).toContain(`url = http://127.0.0.1:${port}/me/repo.git`);
    expect(saved).not.toContain('secret');
  }, 20_000);

  it('removes a token an earlier version saved', async () => {
    const { project, workspace } = await setup('me/old');
    const dir = await workspace.sync(project);
    await git(['remote', 'set-url', 'origin', urlFor('shared-secret', 'me/old')], dir);
    await workspace.sync(project);
    expect(fs.readFileSync(path.join(dir, '.git/config'), 'utf8')).not.toContain('secret');
  }, 20_000);

  it('pushes as the shared account when GitHub refuses the bot, but not on other failures', async () => {
    const { bare, project, agent, workspace } = await setup('me/weak');
    const refused = vi.fn();
    const identities = {
      for: async () => ({ client: {}, git: asBot('weak-secret', 'me/weak') }),
      refused,
    } as unknown as AgentIdentities;
    const dir = await workspace.worktree(project, 'task/1');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    const pushed = await actAs(identities, agent, project, (bot) =>
      workspace.commitAndPush(project, dir, 'task/1', 'work', undefined, bot?.git),
    );
    expect(pushed).toBe(true);
    expect(refused).toHaveBeenCalledOnce();
    expect(pushes).toEqual(['shared-secret']);
    expect(await git(['log', '-1', '--format=%an %s', 'task/1'], bare)).toBe('Nova work');

    const action = vi.fn().mockRejectedValue(Object.assign(new Error('Server error'), { status: 502 }));
    await expect(actAs(identities, agent, project, action)).rejects.toThrow('Server error');
    expect(action).toHaveBeenCalledOnce();
  }, 20_000);
});
