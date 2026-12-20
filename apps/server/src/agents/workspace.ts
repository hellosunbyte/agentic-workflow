import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '@control-room/shared';
import type { Bot, GitHubClient } from '../github';
import { git, slugify } from '../lib/git';

/** Makes commits as an agent's own bot. */
function authorEnv(bot?: Bot['git'] | null): Record<string, string> | undefined {
  if (!bot) return undefined;
  return {
    GIT_AUTHOR_NAME: bot.name,
    GIT_AUTHOR_EMAIL: bot.email,
    GIT_COMMITTER_NAME: bot.name,
    GIT_COMMITTER_EMAIL: bot.email,
  };
}

/**
 * Splits a URL that may hold a token into the plain one, which is safe to save as the remote, and
 * the environment that makes a single git command use the token: neither saved nor in the process list.
 */
function remote(url: string): { url: string; env: Record<string, string> } {
  const parsed = /^https?:/.test(url) ? new URL(url) : null;
  if (!parsed?.password) return { url, env: {} };
  parsed.username = parsed.password = '';
  const plain = parsed.href;
  // Keep settings that already come in this way.
  const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
  return {
    url: plain,
    env: {
      GIT_CONFIG_COUNT: String(n + 2),
      [`GIT_CONFIG_KEY_${n}`]: `url.${url}.insteadOf`,
      [`GIT_CONFIG_VALUE_${n}`]: plain,
      // Also for pushes, where a `pushInsteadOf` of yours for github.com would win otherwise.
      [`GIT_CONFIG_KEY_${n + 1}`]: `url.${url}.pushInsteadOf`,
      [`GIT_CONFIG_VALUE_${n + 1}`]: plain,
    },
  };
}

/**
 * Local git state for a project, under DATA_DIR/repos/<projectId>/:
 *   main/        clone tracking the base branch (planner context, worktree source)
 *   wt/<branch>/ one git worktree per task branch, so developers work in parallel
 */
export class Workspace {
  private locks = new Map<string, Promise<unknown>>();

  constructor(
    private dataDir: string,
    private github: GitHubClient,
  ) {}

  /**
   * Serialises git operations that touch the shared clone (fetch, worktree add/remove, push):
   * they take repo-wide locks. Agent runs happen outside the lock, in their own worktrees.
   */
  private async withLock<T>(projectId: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const prev = this.locks.get(projectId) ?? Promise.resolve();
    const run = prev
      .catch(() => undefined)
      .then(() => {
        signal?.throwIfAborted();
        return fn();
      });
    this.locks.set(
      projectId,
      run.catch(() => undefined),
    );
    if (!signal) return run;
    // Stop waiting at once when aborted, even while another operation holds the lock.
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      run.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  }

  private root(projectId: string) {
    return path.join(this.dataDir, 'repos', projectId);
  }

  mainDir(projectId: string) {
    return path.join(this.root(projectId), 'main');
  }

  async removeProject(projectId: string) {
    await this.withLock(projectId, async () => {
      fs.rmSync(this.root(projectId), { recursive: true, force: true });
    });
    this.locks.delete(projectId);
  }

  /** Clones the repo (first time) or fast-forwards the main checkout to origin/<base>. */
  async sync(project: Project, signal?: AbortSignal): Promise<string> {
    return this.withLock(project.id, () => this.syncUnlocked(project, signal), signal);
  }

  private async syncUnlocked(project: Project, signal?: AbortSignal): Promise<string> {
    const dir = this.mainDir(project.id);
    const { url, env } = remote(await this.github.cloneUrl(project.repo));
    if (!fs.existsSync(path.join(dir, '.git'))) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      await git(['clone', '--quiet', url, dir], undefined, { signal, env }).catch((e: unknown) => {
        // A stopped or failed clone must not leave a half-made checkout that looks complete next time.
        fs.rmSync(dir, { recursive: true, force: true });
        throw e;
      });
    } else {
      await git(['remote', 'set-url', 'origin', url], dir);
    }
    await git(['fetch', '--quiet', '--prune', 'origin'], dir, { signal, env });
    await git(
      ['checkout', '--quiet', '--force', '-B', project.baseBranch, `origin/${project.baseBranch}`],
      dir,
    );
    await git(['clean', '-fdq'], dir);
    return dir;
  }

  branchName(issueNumber: number | null, title: string) {
    return `task/${issueNumber ?? 'x'}-${slugify(title, 40)}`;
  }

  /**
   * Fresh worktree for `branch`. Continues the remote branch if it exists (fix rounds),
   * otherwise starts from origin/<base>.
   */
  async worktree(project: Project, branch: string, signal?: AbortSignal): Promise<string> {
    return this.withLock(project.id, () => this.worktreeUnlocked(project, branch, signal), signal);
  }

  private async worktreeUnlocked(project: Project, branch: string, signal?: AbortSignal): Promise<string> {
    const main = await this.syncUnlocked(project, signal);
    const dir = path.join(this.root(project.id), 'wt', branch.replace(/[^A-Za-z0-9._-]+/g, '_'));
    await this.removeUnlocked(project, dir);
    const { env } = remote(await this.github.cloneUrl(project.repo));
    const remoteHas = (await git(['ls-remote', '--heads', 'origin', branch], main, { signal, env })) !== '';
    if (remoteHas)
      await git(['fetch', '--quiet', 'origin', `${branch}:refs/remotes/origin/${branch}`], main, {
        signal,
        env,
      });
    const from = remoteHas ? `origin/${branch}` : `origin/${project.baseBranch}`;
    await git(['worktree', 'add', '--quiet', '--force', '-B', branch, dir, from], main);
    return dir;
  }

  async removeWorktree(project: Project, dir: string) {
    return this.withLock(project.id, () => this.removeUnlocked(project, dir));
  }

  private async removeUnlocked(project: Project, dir: string) {
    const main = this.mainDir(project.id);
    if (fs.existsSync(dir)) {
      await git(['worktree', 'remove', '--force', dir], main).catch(() =>
        fs.rmSync(dir, { recursive: true, force: true }),
      );
    }
    if (fs.existsSync(main)) await git(['worktree', 'prune'], main).catch(() => undefined);
  }

  /** Commits everything in the worktree and pushes the branch. Returns false if there was nothing to commit. */
  async commitAndPush(
    project: Project,
    dir: string,
    branch: string,
    message: string,
    signal?: AbortSignal,
    bot?: Bot['git'] | null,
  ): Promise<boolean> {
    return this.withLock(
      project.id,
      () => this.commitAndPushUnlocked(project, dir, branch, message, signal, bot),
      signal,
    );
  }

  private async commitAndPushUnlocked(
    project: Project,
    dir: string,
    branch: string,
    message: string,
    signal?: AbortSignal,
    bot?: Bot['git'] | null,
  ): Promise<boolean> {
    await git(['add', '-A'], dir);
    const status = await git(['status', '--porcelain'], dir);
    const ahead = await git(['rev-list', '--count', `@{u}..HEAD`], dir).catch(() => '1');
    if (status) await git(['commit', '--quiet', '-m', message], dir, { env: authorEnv(bot) });
    else if (ahead === '0') return false;
    const { env } = remote(bot?.pushUrl ?? (await this.github.cloneUrl(project.repo)));
    await git(['push', '--quiet', '-u', 'origin', `HEAD:refs/heads/${branch}`], dir, { signal, env });
    return true;
  }

  /** Whether HEAD has commits that `since` does not. An unknown ref counts as changed. */
  async changedSince(dir: string, since: string): Promise<boolean> {
    const count = await git(['rev-list', '--count', `${since}..HEAD`], dir).catch(() => '1');
    return count !== '0';
  }

  async head(dir: string): Promise<string> {
    return git(['rev-parse', 'HEAD'], dir);
  }

  /**
   * Brings the base branch into a task branch (fix rounds after other PRs merged).
   * On conflict the merge is left in progress so the developer can resolve the markers;
   * commitAndPush then concludes it.
   */
  async mergeBase(dir: string, base: string, bot?: Bot['git'] | null): Promise<'clean' | 'conflict'> {
    try {
      await git(['merge', '--no-edit', '--quiet', `origin/${base}`], dir, { env: authorEnv(bot) });
      return 'clean';
    } catch {
      const unmerged = await git(['diff', '--name-only', '--diff-filter=U'], dir).catch(() => '');
      if (unmerged) return 'conflict';
      await git(['merge', '--abort'], dir).catch(() => undefined);
      return 'clean';
    }
  }

  /** Diff of the worktree branch against the base, for the reviewer. */
  async diff(dir: string, base: string, maxBytes = 200_000): Promise<string> {
    const d = await git(['diff', `origin/${base}...HEAD`], dir);
    return d.length > maxBytes ? d.slice(0, maxBytes) + '\n\n[diff truncated]' : d;
  }
}
