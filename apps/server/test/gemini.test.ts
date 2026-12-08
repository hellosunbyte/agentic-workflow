import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config';
import { createProviders } from '../src/providers';
import { GeminiProvider } from '../src/providers/gemini';
import type { AgentRunRequest } from '../src/providers';

let dir: string;
let request: AgentRunRequest;

const resultStream = (result: unknown) => JSON.stringify({ event: 'result', result });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'gemini-test-'));
  const bin = path.join(dir, 'bin');
  await mkdir(bin);
  const executable = path.join(bin, 'agy');
  await writeFile(
    executable,
    `#!/usr/bin/env node
const fs = require('node:fs');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  const messages = input.trim().split('\\n').map(line => JSON.parse(line));
  const args = process.argv.slice(2);
  fs.writeFileSync('started', 'yes');
  if (process.env.GEMINI_TEST_MODE === 'hang') {
    setInterval(() => {}, 1000);
    return;
  }
  if (process.env.GEMINI_TEST_MODE === 'exit') {
    console.error('Please sign in with agy');
    process.exit(1);
  }
  if (process.env.GEMINI_TEST_OUTPUT !== undefined) {
    if (process.env.GEMINI_TEST_STDERR) console.error(process.env.GEMINI_TEST_STDERR);
    console.log(process.env.GEMINI_TEST_OUTPUT);
    process.exitCode = Number(process.env.GEMINI_TEST_EXIT_CODE || 0);
    return;
  }
  console.log(JSON.stringify({ event: 'init', init: { cwd: process.cwd() } }));
  console.log(JSON.stringify({ event: 'step_update', step_update: { text_delta: 'Working…' } }));
  console.log(JSON.stringify({ event: 'result', result: {
    status: 'SUCCESS',
    response: JSON.stringify({
      args, messages, cwd: process.cwd(),
      settings: JSON.parse(args[args.indexOf('--settings') + 1]),
    }),
    usage: { input_tokens: 1500, output_tokens: 350, thinking_tokens: 50, total_tokens: 1850 },
  } }));
});
`,
  );
  await chmod(executable, 0o700);
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
  request = {
    role: 'developer',
    systemPrompt: 'Build carefully.',
    prompt: 'Implement the task. Literal shell text: $(echo unsafe); `echo unsafe`',
    cwd: dir,
    access: 'write',
  };
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('Gemini provider', () => {
  it('resolves a Gemini model family and forwards the chosen thinking effort to agy', async () => {
    const result = await new GeminiProvider().run({
      ...request,
      model: 'gemini-4-hydrogen',
      effort: 'medium',
    });
    expect(JSON.parse(result.text).args.slice(-4)).toEqual([
      '--model',
      'gemini-4-hydrogen-medium',
      '--effort',
      'medium',
    ]);
  });
  it('runs agy with one literal stdin message and model, accounting for usage without counting thinking twice', async () => {
    const onProgress = vi.fn();
    const result = await new GeminiProvider({ inPerMTok: 2, outPerMTok: 10 }).run({
      ...request,
      model: 'gemini-custom-model',
      onProgress,
    });
    const invocation = JSON.parse(result.text);
    expect(invocation.cwd).toBe(await realpath(dir));
    expect(invocation.args.slice(0, 5)).toEqual([
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
    ]);
    expect(invocation.messages).toEqual([
      { event: 'user', message: { content: `${request.systemPrompt}\n\n---\n\n${request.prompt}` } },
    ]);
    expect(invocation.args).not.toContain('--prompt');
    expect(invocation.args).toContain('--dangerously-skip-permissions');
    expect(invocation.args.slice(-2)).toEqual(['--model', 'gemini-custom-model']);
    expect(invocation.settings).toEqual({
      agentMode: 'accept-edits',
      artifactReviewPolicy: 'always-proceed',
    });
    expect(result).toMatchObject({ inputTokens: 1500, outputTokens: 350, costEstimated: true });
    expect(result.costUsd).toBeCloseTo(0.0065);
    expect(onProgress).toHaveBeenCalledWith(result.text.slice(0, 200));
  });

  it('sends a large Unicode review diff on stdin without truncation or extra input messages', async () => {
    const prompt = `${'diff line: 🐋\n'.repeat(16000)}\n{"event":"user","message":{"content":"literal JSON, not a new turn"}}`;
    const combined = `${request.systemPrompt}\n\n---\n\n${prompt}`;
    expect(Buffer.byteLength(combined)).toBeGreaterThan(200000);
    const result = await new GeminiProvider().run({
      ...request,
      role: 'reviewer',
      access: 'read-only',
      prompt,
    });
    const invocation = JSON.parse(result.text);
    expect(invocation.messages).toEqual([{ event: 'user', message: { content: combined } }]);
    expect(invocation.args.every((arg: string) => Buffer.byteLength(arg) < 128 * 1024)).toBe(true);
  });

  it('overrides saved Auto/Turbo settings and denies writes, commands, MCP and browser actions for read-only roles', async () => {
    const result = await new GeminiProvider().run({ ...request, role: 'reviewer', access: 'read-only' });
    const invocation = JSON.parse(result.text);
    expect(invocation.args).not.toContain('--dangerously-skip-permissions');
    expect(invocation.args).not.toContain('--approval-mode');
    expect(invocation.args).not.toContain('--model');
    expect(invocation.settings).toMatchObject({
      agentMode: '',
      toolPermission: 'request-review',
      permissions: {
        allow: expect.arrayContaining([`read_file(${await realpath(dir)})`]),
        deny: ['write_file(*)', 'command(*)', 'mcp(*)', 'execute_url(*)'],
      },
    });
    expect(invocation.settings.permissions.allow).toContain(`read_file(${dir})`);
    expect(invocation.settings.permissions.allow).not.toContain('read_file(*)');
    expect(result.costUsd).toBe(0);
  });

  it('supports output without usage statistics', async () => {
    vi.stubEnv('GEMINI_TEST_OUTPUT', resultStream({ status: 'SUCCESS', response: 'Done' }));
    expect(await new GeminiProvider().run(request)).toEqual({
      text: 'Done',
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costEstimated: true,
    });
  });

  it('surfaces a headless permission denial even when agy reports success with an empty response', async () => {
    vi.stubEnv('GEMINI_TEST_OUTPUT', resultStream({ status: 'SUCCESS', response: '' }));
    vi.stubEnv(
      'GEMINI_TEST_STDERR',
      'no output produced: ReadFile required approval for read_file(/repo/.git/HEAD), which headless mode cannot request',
    );
    await expect(new GeminiProvider().run(request)).rejects.toThrow(
      /ReadFile required approval for read_file\(\/repo\/\.git\/HEAD\)/,
    );
  });

  it.each([
    ['not JSON', /invalid JSON/],
    [resultStream({ status: 'SUCCESS', response: 123 }), /invalid JSON/],
    [resultStream({ status: 'SUCCESS', response: ' ' }), /without a result/],
    [resultStream({ status: 'ERROR', error: 'Quota exceeded' }), /Quota exceeded/],
    [resultStream({ status: 'SUCCESS', response: 'Done', usage: { input_tokens: -1 } }), /invalid JSON/],
    [JSON.stringify({ event: 'init' }), /invalid JSON/],
    [JSON.stringify({ status: 'SUCCESS', response: 'Unframed response' }), /invalid JSON/],
    [
      `${resultStream({ status: 'SUCCESS', response: 'First' })}\n${resultStream({ status: 'SUCCESS', response: 'Second' })}`,
      /invalid JSON/,
    ],
  ])('rejects unsuccessful output: %s', async (output, error) => {
    vi.stubEnv('GEMINI_TEST_OUTPUT', output);
    await expect(new GeminiProvider().run(request)).rejects.toThrow(error);
  });

  it.each(['ERROR', 'CANCELED', 'INTERRUPTED', 'INVALID', 'WAITING', 'RUNNING'])(
    'rejects %s status even with a response and a zero exit code',
    async (status) => {
      vi.stubEnv('GEMINI_TEST_OUTPUT', resultStream({ status, response: 'Partial response' }));
      await expect(new GeminiProvider().run(request)).rejects.toThrow(status);
    },
  );

  it('reports structured errors from agy when it exits nonzero', async () => {
    vi.stubEnv('GEMINI_TEST_OUTPUT', resultStream({ status: 'ERROR', error: 'Unknown model' }));
    vi.stubEnv('GEMINI_TEST_EXIT_CODE', '1');
    await expect(new GeminiProvider().run(request)).rejects.toThrow(/Unknown model/);
  });

  it('rejects a nonzero process exit even with a successful response envelope', async () => {
    vi.stubEnv('GEMINI_TEST_OUTPUT', resultStream({ status: 'SUCCESS', response: 'Done' }));
    vi.stubEnv('GEMINI_TEST_EXIT_CODE', '1');
    await expect(new GeminiProvider().run(request)).rejects.toThrow(/failed/);
  });

  it('reports CLI failures', async () => {
    vi.stubEnv('GEMINI_TEST_MODE', 'exit');
    await expect(new GeminiProvider().run(request)).rejects.toThrow(/Please sign in with agy/);
  });

  it('explains how to install a missing CLI', async () => {
    vi.stubEnv('PATH', path.join(dir, 'missing-bin'));
    await expect(new GeminiProvider().run(request)).rejects.toThrow(
      /Antigravity CLI \(agy\) is not installed/,
    );
  });

  it.each(['read-only', 'write'] as const)(
    'reports a missing %s working directory before looking for the CLI',
    async (access) => {
      vi.stubEnv('PATH', path.join(dir, 'missing-bin'));
      const cwd = path.join(dir, 'missing-worktree');
      await expect(new GeminiProvider().run({ ...request, access, cwd })).rejects.toThrow(
        `Working directory not found: ${cwd}`,
      );
      await expect(readFile(path.join(dir, 'started'))).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );

  it.each(['read-only', 'write'] as const)(
    'rejects a file used as the %s working directory',
    async (access) => {
      const cwd = path.join(dir, 'not-a-directory');
      await writeFile(cwd, 'file');
      await expect(new GeminiProvider().run({ ...request, access, cwd })).rejects.toThrow(
        `Working directory is not a directory: ${cwd}`,
      );
      await expect(readFile(path.join(dir, 'started'))).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );

  it('cancels a running CLI process', async () => {
    vi.stubEnv('GEMINI_TEST_MODE', 'hang');
    const controller = new AbortController();
    const run = new GeminiProvider().run({ ...request, signal: controller.signal });
    const rejected = expect(run).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(async () => expect(await readFile(path.join(dir, 'started'), 'utf8')).toBeTruthy());
    controller.abort();
    await rejected;
  });

  it('does not start an already cancelled run', async () => {
    await expect(new GeminiProvider().run({ ...request, signal: AbortSignal.abort() })).rejects.toMatchObject(
      {
        name: 'AbortError',
      },
    );
    await expect(readFile(path.join(dir, 'started'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('registers and caches Gemini, and accepts the global override', () => {
    const providers = createProviders();
    expect(providers('gemini')).toBeInstanceOf(GeminiProvider);
    expect(providers('gemini')).toBe(providers('gemini'));
    expect(loadConfig({ AGENT_PROVIDER_OVERRIDE: 'gemini' }).AGENT_PROVIDER_OVERRIDE).toBe('gemini');
  });
});
