import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { geminiRuntimeModel } from '@control-room/shared';
import type { AgentProvider, AgentRunRequest, AgentRunResult } from './types';

const tokenCount = z.number().finite().nonnegative().default(0);
const streamEventSchema = z.object({ event: z.string(), result: z.unknown().optional() });
const outputSchema = z.object({
  status: z.string(),
  response: z.string().optional(),
  error: z.string().optional(),
  usage: z
    .object({
      input_tokens: tokenCount,
      output_tokens: tokenCount,
    })
    .optional(),
});

/** Gemini in the app runs through Antigravity CLI (`agy`) and its server-side sign-in. */
export class GeminiProvider implements AgentProvider {
  readonly id = 'gemini' as const;

  constructor(private pricing: { inPerMTok: number; outPerMTok: number } = { inPerMTok: 0, outPerMTok: 0 }) {}

  async run(req: AgentRunRequest): Promise<AgentRunResult> {
    req.signal?.throwIfAborted();
    const cwd = path.resolve(req.cwd);
    const directory = await stat(cwd).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw new Error(`Working directory not found: ${cwd}`);
      throw error;
    });
    if (!directory.isDirectory()) throw new Error(`Working directory is not a directory: ${cwd}`);
    const readRoots = req.access === 'read-only' ? [...new Set([cwd, await realpath(cwd)])] : [];
    const args = [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      '--settings',
      JSON.stringify(
        req.access === 'read-only'
          ? {
              // Pin permissions per run so saved Auto/Turbo settings cannot grant write access.
              agentMode: '',
              toolPermission: 'request-review',
              permissions: {
                // Headless agy can ask even for .git/HEAD inside cwd; grant scoped reads explicitly.
                allow: readRoots.map((root) => `read_file(${root})`),
                deny: ['write_file(*)', 'command(*)', 'mcp(*)', 'execute_url(*)'],
              },
            }
          : { agentMode: 'accept-edits', artifactReviewPolicy: 'always-proceed' },
      ),
    ];
    if (req.access === 'write') args.push('--dangerously-skip-permissions');
    const model = geminiRuntimeModel(req.model, req.effort);
    if (model) args.push('--model', model);
    if (req.effort) args.push('--effort', req.effort);
    const { stdout, stderr, error } = await new Promise<{
      stdout: string;
      stderr: string;
      error: Error | null;
    }>((resolve, reject) => {
      const child = execFile(
        'agy',
        args,
        {
          cwd,
          signal: req.signal,
          killSignal: 'SIGKILL',
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
          // A Staff member's Gemini API key, for Antigravity setups that read it from the environment.
          ...(req.connection
            ? {
                env: {
                  ...process.env,
                  GEMINI_API_KEY: req.connection.apiKey,
                  GOOGLE_API_KEY: req.connection.apiKey,
                },
              }
            : {}),
        },
        (error, stdout, stderr) => {
          if (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
              reject(
                new Error(
                  'Antigravity CLI (agy) is not installed. Install it from https://antigravity.google/download and run agy to sign in to Gemini.',
                ),
              );
            } else if (req.signal?.aborted) {
              reject(error);
            } else resolve({ stdout, stderr, error });
          } else resolve({ stdout, stderr, error: null });
        },
      );
      // The CLI may exit before consuming stdin (e.g. missing credentials); execFile reports it.
      child.stdin?.on('error', () => {});
      // One framed turn avoids OS argument-size limits and preserves literal newlines in the prompt.
      child.stdin?.end(
        `${JSON.stringify({
          event: 'user',
          message: { content: `${req.systemPrompt}\n\n---\n\n${req.prompt}` },
        })}\n`,
      );
    });

    let output: z.infer<typeof outputSchema>;
    try {
      let result: unknown;
      let results = 0;
      for (const line of stdout.split(/\r?\n/).filter((line) => line.trim())) {
        const event = streamEventSchema.parse(JSON.parse(line));
        if (event.event === 'result') {
          result = event.result;
          results++;
        }
      }
      if (results !== 1) throw new Error('Expected one result for the single input turn');
      output = outputSchema.parse(result);
    } catch {
      if (error) throw new Error(`Gemini run via agy failed: ${stderr.trim() || error.message}`);
      throw new Error('Antigravity CLI (agy) returned an invalid JSON result stream');
    }
    if (error || output.status !== 'SUCCESS' || output.error) {
      throw new Error(
        `Gemini run via agy failed: ${output.error || stderr.trim() || error?.message || output.status}`,
      );
    }
    if (!output.response?.trim()) {
      throw new Error(
        stderr.trim()
          ? `Gemini run ended without a result: ${stderr.trim()}`
          : 'Gemini run ended without a result. Antigravity returned an empty response; check agy sign-in, quota and read permissions.',
      );
    }

    const inputTokens = output.usage?.input_tokens ?? 0;
    // agy includes thinking tokens in output_tokens; do not count them twice.
    const outputTokens = output.usage?.output_tokens ?? 0;
    const pricing = this.pricing;
    const costUsd = (inputTokens / 1e6) * pricing.inPerMTok + (outputTokens / 1e6) * pricing.outPerMTok;
    req.onProgress?.(output.response.trim().split('\n')[0]!.slice(0, 200));
    return { text: output.response, costUsd, inputTokens, outputTokens, costEstimated: true };
  }
}
