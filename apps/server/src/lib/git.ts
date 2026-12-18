import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export class GitError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message);
  }
}

/**
 * Runs git without prompts. Returns trimmed stdout. Secrets in URLs are masked in errors.
 * `signal` kills git (e.g. when you stop the agent); a transfer that stalls below 1 KB/s for a
 * minute fails by itself, so a dead connection cannot hold a turn (or a cancel) forever.
 */
export async function git(
  args: string[],
  cwd?: string,
  opts: { env?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<string> {
  try {
    const { stdout } = await exec('git', args, {
      cwd,
      signal: opts.signal,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_HTTP_LOW_SPEED_LIMIT: process.env.GIT_HTTP_LOW_SPEED_LIMIT ?? '1000',
        GIT_HTTP_LOW_SPEED_TIME: process.env.GIT_HTTP_LOW_SPEED_TIME ?? '60',
        GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME ?? 'Control Room',
        GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL ?? 'control-room@localhost',
        GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME ?? 'Control Room',
        GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL ?? 'control-room@localhost',
        ...opts.env,
      },
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (e) {
    if (opts.signal?.aborted) throw opts.signal.reason;
    const err = e as { stderr?: string; message: string };
    const mask = (s: string) => s.replace(/\/\/[^@/\s]+@/g, '//***@');
    throw new GitError(
      mask(`git ${args.join(' ')} failed: ${err.stderr || err.message}`),
      mask(err.stderr ?? ''),
    );
  }
}

export const slugify = (s: string, max = 40) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '') || 'task';
