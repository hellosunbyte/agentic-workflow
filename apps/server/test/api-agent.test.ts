import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listModels } from '../src/lib/openai-compat';
import { ApiAgentProvider } from '../src/providers/api';
import { insideRoot, runTool } from '../src/providers/api-tools';

const connection = { kind: 'openrouter' as const, baseUrl: 'https://example.test/v1', apiKey: 'sk-test' };

function tmpRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-api-agent-'));
  fs.writeFileSync(path.join(dir, 'hello.txt'), 'hello\nworld\n');
  return dir;
}

/** A fake chat API answering from a script of assistant messages; records every request body. */
function scripted(replies: object[]) {
  const bodies: Record<string, unknown>[] = [];
  const headers: Record<string, string>[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));
    headers.push(init.headers as Record<string, string>);
    const message = replies[bodies.length - 1];
    if (!message) return new Response('{"error":{"message":"script ended"}}', { status: 400 });
    return Response.json({
      choices: [{ message }],
      usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.001 },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies, headers };
}

const call = (id: string, name: string, args: object) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

describe('built-in API agent', () => {
  it('drives tools until the model answers, and tallies usage', async () => {
    const cwd = tmpRepo();
    const api = scripted([
      { content: 'Looking around', tool_calls: [call('1', 'read_file', { path: 'hello.txt' })] },
      {
        content: null,
        tool_calls: [
          call('2', 'edit_file', { path: 'hello.txt', old_text: 'world', new_text: 'there' }),
          call('3', 'write_file', { path: 'src/new.ts', content: 'export const x = 1;\n' }),
        ],
      },
      { content: '{"summary":"done"}' },
    ]);
    const progress: string[] = [];
    const result = await new ApiAgentProvider({ fetchImpl: api.fetchImpl }).run({
      role: 'developer',
      systemPrompt: 'ROLE PROMPT',
      prompt: 'Change world to there',
      cwd,
      model: 'vendor/model',
      effort: 'max',
      access: 'write',
      connection,
      onProgress: (l) => progress.push(l),
    });
    expect(result).toMatchObject({
      text: '{"summary":"done"}',
      inputTokens: 300,
      outputTokens: 30,
      costEstimated: false,
    });
    expect(result.costUsd).toBeCloseTo(0.003);
    expect(fs.readFileSync(path.join(cwd, 'hello.txt'), 'utf8')).toBe('hello\nthere\n');
    expect(fs.readFileSync(path.join(cwd, 'src/new.ts'), 'utf8')).toContain('export const x');

    const first = api.bodies[0]!;
    expect(first).toMatchObject({
      model: 'vendor/model',
      reasoning: { effort: 'high' },
      usage: { include: true },
    });
    expect((first.messages as { content: string }[])[0]!.content).toContain('ROLE PROMPT');
    expect((first.tools as { function: { name: string } }[]).map((t) => t.function.name)).toContain(
      'run_command',
    );
    expect(api.headers[0]!.Authorization).toBe('Bearer sk-test');
    // The tool result went back to the model with the call id.
    const second = api.bodies[1]!.messages as { role: string; tool_call_id?: string; content: string }[];
    expect(second.find((m) => m.role === 'tool')).toMatchObject({ tool_call_id: '1' });
    expect(second.find((m) => m.role === 'tool')!.content).toContain('world');
    expect(progress).toContain('Reading hello.txt');
  });

  it('gives read-only agents no write tools and refuses writes', async () => {
    const cwd = tmpRepo();
    const api = scripted([
      { content: '', tool_calls: [call('1', 'write_file', { path: 'x.txt', content: 'no' })] },
      { content: 'ok' },
    ]);
    await new ApiAgentProvider({ fetchImpl: api.fetchImpl }).run({
      role: 'reviewer',
      systemPrompt: '',
      prompt: 'Review',
      cwd,
      model: 'm',
      access: 'read-only',
      connection,
    });
    const names = (api.bodies[0]!.tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(names).toEqual(['list_files', 'read_file', 'search']);
    expect(fs.existsSync(path.join(cwd, 'x.txt'))).toBe(false);
    const toolMsg = (api.bodies[1]!.messages as { role: string; content: string }[]).find(
      (m) => m.role === 'tool',
    );
    expect(toolMsg!.content).toMatch(/not available/);
  });

  it('reports a failing API with its cost so far', async () => {
    const api = scripted([{ content: '', tool_calls: [call('1', 'list_files', {})] }]);
    await expect(
      new ApiAgentProvider({ fetchImpl: api.fetchImpl }).run({
        role: 'qa',
        systemPrompt: '',
        prompt: 'Test',
        cwd: tmpRepo(),
        model: 'm',
        access: 'read-only',
        connection,
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining('script ended'), costUsd: 0.001 });
  });

  it('needs a connection and a model', async () => {
    const p = new ApiAgentProvider();
    const base = {
      role: 'qa' as const,
      systemPrompt: '',
      prompt: '',
      cwd: '/tmp',
      access: 'read-only' as const,
    };
    await expect(p.run({ ...base, model: 'm' })).rejects.toThrow(/connection/);
    await expect(p.run({ ...base, connection })).rejects.toThrow(/model/);
  });
});

describe('API agent tools', () => {
  it('keeps every path inside the working directory', async () => {
    const cwd = tmpRepo();
    await expect(insideRoot(cwd, '../outside.txt')).rejects.toThrow(/outside/);
    await expect(insideRoot(cwd, '/etc/passwd')).rejects.toThrow(/outside/);
    fs.symlinkSync(os.tmpdir(), path.join(cwd, 'escape'));
    await expect(insideRoot(cwd, 'escape/x')).rejects.toThrow(/outside/);
    expect(await runTool(cwd, 'write', 'read_file', JSON.stringify({ path: '../../etc/hosts' }))).toMatch(
      /outside the working directory/,
    );
    expect(await insideRoot(cwd, 'new/dir/file.ts')).toBe(path.join(fs.realpathSync(cwd), 'new/dir/file.ts'));
  });

  it('searches, edits uniquely and runs commands', async () => {
    const cwd = tmpRepo();
    expect(await runTool(cwd, 'read-only', 'search', JSON.stringify({ pattern: 'wor.d' }))).toBe(
      'hello.txt:2:world',
    );
    fs.writeFileSync(path.join(cwd, 'dup.txt'), 'a\na\n');
    expect(
      await runTool(
        cwd,
        'write',
        'edit_file',
        JSON.stringify({ path: 'dup.txt', old_text: 'a', new_text: 'b' }),
      ),
    ).toMatch(/more than once/);
    const out = await runTool(cwd, 'write', 'run_command', JSON.stringify({ command: 'echo hi && exit 3' }));
    expect(out).toBe('exit code 3\nhi\n');
    expect(await runTool(cwd, 'write', 'read_file', '{not json')).toMatch(/not a JSON object/);
  });
});

describe('listModels', () => {
  it('normalises OpenRouter and OpenAI-style model lists', async () => {
    const fetchImpl = (async () =>
      Response.json({
        data: [
          {
            id: 'z/model',
            name: 'Zed',
            context_length: 131072,
            pricing: { prompt: '0.000003', completion: '0.000015' },
            supported_parameters: ['tools', 'temperature'],
          },
          { id: 'models/gemini-x' },
        ],
      })) as unknown as typeof fetch;
    expect(await listModels(connection, { fetchImpl })).toEqual([
      { id: 'gemini-x' },
      {
        id: 'z/model',
        name: 'Zed',
        contextLength: 131072,
        pricing: { inPerMTok: 3, outPerMTok: 15 },
        tools: true,
      },
    ]);
  });
});
