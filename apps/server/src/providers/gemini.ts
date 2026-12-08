import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { AgentProvider, AgentRunRequest, AgentRunResult } from './types';

const tokenCount = z.number().finite().nonnegative().default(0);
const outputSchema = z.object({
  response: z.string().optional(),
  error: z.object({ message: z.string().optional() }).optional(),
  stats: z
    .object({
      models: z
        .record(
          z.string(),
          z.object({
            tokens: z
              .object({ prompt: tokenCount, candidates: tokenCount, thoughts: tokenCount })
              .default({ prompt: 0, candidates: 0, thoughts: 0 }),
          }),
        )
        .default({}),
    })
    .optional(),
});

const READ_ONLY_TOOLS = ['read_file', 'read_many_files', 'list_directory', 'glob', 'grep_search'];

/** Gemini CLI uses the server user's cached Google sign-in, or GEMINI_API_KEY / Vertex AI auth. */
export class GeminiProvider implements AgentProvider {
  readonly id = 'gemini' as const;

  constructor(private pricing: { inPerMTok: number; outPerMTok: number } = { inPerMTok: 0, outPerMTok: 0 }) {}

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    req.signal?.throwIfAborted();
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'control-room-gemini-'));
    try {
      const settingsPath = path.join(tempDir, 'settings.json');
      await writeFile(
        settingsPath,
        JSON.stringify({
          context: { fileName: ['GEMINI.md', 'AGENTS.md', 'CLAUDE.md'] },
          ...(req.access === 'read-only'
            ? {
                // Restrict tools instead of Plan Mode, which can transition to write access.
                tools: { core: READ_ONLY_TOOLS },
                admin: { mcp: { enabled: false }, extensions: { enabled: false } },
                hooksConfig: { enabled: false },
              }
            : {}),
        }),
        { mode: 0o600 },
      );
      const args = [
        '--prompt',
        'Follow the role instructions and task provided on stdin.',
        '--output-format',
        'json',
        '--approval-mode',
        req.access === 'write' ? 'yolo' : 'default',
      ];
      if (req.model) args.push('--model', req.model);
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          'gemini',
          args,
          {
            cwd: req.cwd,
            signal: req.signal,
            encoding: 'utf8',
            maxBuffer: 16 * 1024 * 1024,
            env: { ...process.env, GEMINI_CLI_SYSTEM_SETTINGS_PATH: settingsPath },
          },
          (error, stdout, stderr) => {
            if (error) {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                reject(
                  new Error(
                    'Gemini CLI is not installed. Install @google/gemini-cli and run gemini to sign in.',
                  ),
                );
              } else if (req.signal?.aborted) {
                reject(error);
              } else {
                reject(new Error(`Gemini run failed: ${stderr.trim() || error.message}`));
              }
            } else resolve(stdout);
          },
        );
        // The CLI may exit before consuming stdin (e.g. missing credentials); execFile reports it.
        child.stdin?.on('error', () => {});
        child.stdin?.end(`${req.systemPrompt}\n\n---\n\n${req.prompt}`);
      });

      let output: z.infer<typeof outputSchema>;
      try {
        output = outputSchema.parse(JSON.parse(stdout));
      } catch {
        throw new Error('Gemini CLI returned invalid JSON output');
      }
      if (output.error) throw new Error(`Gemini run failed: ${output.error.message || 'Unknown error'}`);
      if (!output.response?.trim()) throw new Error('Gemini run ended without a result');

      const usage = Object.values(output.stats?.models ?? {});
      const inputTokens = usage.reduce((sum, model) => sum + model.tokens.prompt, 0);
      const outputTokens = usage.reduce(
        (sum, model) => sum + model.tokens.candidates + model.tokens.thoughts,
        0,
      );
      const costUsd =
        (inputTokens / 1e6) * this.pricing.inPerMTok + (outputTokens / 1e6) * this.pricing.outPerMTok;
      req.onProgress?.(output.response.trim().split('\n')[0]!.slice(0, 200));
      return { text: output.response, costUsd, inputTokens, outputTokens, costEstimated: true };
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }
}
