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

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'gemini-test-'));
  const bin = path.join(dir, 'bin');
  await mkdir(bin);
  const executable = path.join(bin, 'gemini');
  await writeFile(
    executable,
    `#!/usr/bin/env node
const fs = require('node:fs');
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => prompt += chunk);
process.stdin.on('end', () => {
  const settingsPath = process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
  fs.writeFileSync('settings-path', settingsPath);
  if (process.env.GEMINI_TEST_MODE === 'hang') {
    setInterval(() => {}, 1000);
    return;
  }
  if (process.env.GEMINI_TEST_MODE === 'exit') {
    console.error('Please sign in to Gemini');
    process.exit(42);
  }
  if (process.env.GEMINI_TEST_OUTPUT !== undefined) {
    console.log(process.env.GEMINI_TEST_OUTPUT);
    return;
  }
  console.log(JSON.stringify({
    response: JSON.stringify({
      args: process.argv.slice(2), cwd: process.cwd(), prompt,
      settings: JSON.parse(fs.readFileSync(settingsPath, 'utf8')),
    }),
    stats: { models: {
      pro: { tokens: { prompt: 1000, candidates: 200, thoughts: 50 } },
      flash: { tokens: { prompt: 500, candidates: 100 } },
    } },
  }));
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

async function expectSettingsCleaned() {
  const settingsPath = await readFile(path.join(dir, 'settings-path'), 'utf8');
  await expect(readFile(settingsPath)).rejects.toMatchObject({ code: 'ENOENT' });
}

describe('Gemini provider', () => {
  it('runs in the worktree, passes literal prompts on stdin, selects a model and accounts for usage', async () => {
    const onProgress = vi.fn();
    const result = await new GeminiProvider({ inPerMTok: 2, outPerMTok: 10 }).run({
      ...request,
      model: 'gemini-custom-model',
      onProgress,
    });
    const invocation = JSON.parse(result.text);
    expect(invocation.cwd).toBe(await realpath(dir));
    expect(invocation.prompt).toBe(`${request.systemPrompt}\n\n---\n\n${request.prompt}`);
    expect(invocation.args).toEqual([
      '--prompt',
      'Follow the role instructions and task provided on stdin.',
      '--output-format',
      'json',
      '--approval-mode',
      'yolo',
      '--model',
      'gemini-custom-model',
    ]);
    expect(invocation.settings.context.fileName).toContain('AGENTS.md');
    expect(result).toMatchObject({ inputTokens: 1500, outputTokens: 350, costEstimated: true });
    expect(result.costUsd).toBeCloseTo(0.0065);
    expect(onProgress).toHaveBeenCalledWith(result.text.slice(0, 200));
    await expectSettingsCleaned();
  });

  it('restricts read-only roles to reading and searching, without hooks or external tools', async () => {
    const result = await new GeminiProvider().run({ ...request, role: 'reviewer', access: 'read-only' });
    const invocation = JSON.parse(result.text);
    expect(invocation.args).toContain('default');
    expect(invocation.args).not.toContain('--model');
    expect(invocation.settings).toMatchObject({
      tools: { core: ['read_file', 'read_many_files', 'list_directory', 'glob', 'grep_search'] },
      admin: { mcp: { enabled: false }, extensions: { enabled: false } },
      hooksConfig: { enabled: false },
    });
    expect(result.costUsd).toBe(0);
    await expectSettingsCleaned();
  });

  it('supports output without usage statistics', async () => {
    vi.stubEnv('GEMINI_TEST_OUTPUT', JSON.stringify({ response: 'Done' }));
    expect(await new GeminiProvider().run(request)).toEqual({
      text: 'Done',
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costEstimated: true,
    });
  });

  it.each([
    ['not JSON', /invalid JSON/],
    [JSON.stringify({ response: 123 }), /invalid JSON/],
    [JSON.stringify({ response: ' ' }), /without a result/],
    [JSON.stringify({ error: { message: 'Quota exceeded' } }), /Quota exceeded/],
  ])('rejects unsuccessful output: %s', async (output, error) => {
    vi.stubEnv('GEMINI_TEST_OUTPUT', output);
    await expect(new GeminiProvider().run(request)).rejects.toThrow(error);
    await expectSettingsCleaned();
  });

  it('reports CLI failures and cleans up settings', async () => {
    vi.stubEnv('GEMINI_TEST_MODE', 'exit');
    await expect(new GeminiProvider().run(request)).rejects.toThrow(/Please sign in to Gemini/);
    await expectSettingsCleaned();
  });

  it('explains how to install a missing CLI', async () => {
    vi.stubEnv('PATH', path.join(dir, 'missing-bin'));
    await expect(new GeminiProvider().run(request)).rejects.toThrow(/Install @google\/gemini-cli/);
  });

  it('cancels a running CLI process and cleans up settings', async () => {
    vi.stubEnv('GEMINI_TEST_MODE', 'hang');
    const controller = new AbortController();
    const run = new GeminiProvider().run({ ...request, signal: controller.signal });
    const rejected = expect(run).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(async () =>
      expect(await readFile(path.join(dir, 'settings-path'), 'utf8')).toBeTruthy(),
    );
    controller.abort();
    await rejected;
    await expectSettingsCleaned();
  });

  it('does not start an already cancelled run', async () => {
    await expect(new GeminiProvider().run({ ...request, signal: AbortSignal.abort() })).rejects.toMatchObject(
      {
        name: 'AbortError',
      },
    );
    await expect(readFile(path.join(dir, 'settings-path'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('registers and caches Gemini, and accepts the global override', () => {
    const providers = createProviders();
    expect(providers('gemini')).toBeInstanceOf(GeminiProvider);
    expect(providers('gemini')).toBe(providers('gemini'));
    expect(loadConfig({ AGENT_PROVIDER_OVERRIDE: 'gemini' }).AGENT_PROVIDER_OVERRIDE).toBe('gemini');
  });
});
