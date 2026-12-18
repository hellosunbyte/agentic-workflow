import { spawn } from 'node:child_process';

export interface CommandResult {
  code: number | null;
  /** Combined stdout+stderr, last `maxChars` characters. */
  output: string;
  timedOut: boolean;
}

/** Runs a project command (setup/test) through bash in `cwd`, killing it after `timeoutMs`. */
export function runCommand(
  command: string,
  cwd: string,
  opts: { timeoutMs?: number; maxChars?: number; signal?: AbortSignal } = {},
): Promise<CommandResult> {
  const { timeoutMs = 15 * 60_000, maxChars = 20_000 } = opts;
  opts.signal?.throwIfAborted();
  return new Promise((resolve) => {
    const child = spawn('bash', ['-lc', command], {
      cwd,
      env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
      detached: true,
    });
    let output = '';
    let timedOut = false;
    const append = (b: Buffer) => {
      output += b.toString();
      if (output.length > maxChars * 2) output = output.slice(-maxChars);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const kill = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    opts.signal?.addEventListener('abort', kill, { once: true });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', kill);
      resolve({ code, output: output.slice(-maxChars), timedOut });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', kill);
      resolve({ code: -1, output: String(e), timedOut });
    });
  });
}
