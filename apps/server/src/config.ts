import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(4317),
  HOST: z.string().default('127.0.0.1'),
  DATA_DIR: z.string().default('./data'),
  /** `live` talks to github.com with GITHUB_TOKEN; `fake` keeps an in-memory GitHub (demo/dev). */
  GITHUB_MODE: z.enum(['live', 'fake']).default('live'),
  GITHUB_TOKEN: z.string().default(''),
  /** Overrides every project's provider choice, e.g. `mock` to run the whole flow without a model. */
  AGENT_PROVIDER_OVERRIDE: z.enum(['', 'claude', 'codex', 'gemini', 'mock']).default(''),
  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_CHAT_ID: z.string().default(''),
  APP_URL: z.string().default(''),
  DISPATCH_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  CI_WAIT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 60_000),
  AGENT_RUN_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30 * 60_000),
  /** `1` seeds a sample project on first start when the database is empty. */
  DEMO_SEED: z.enum(['0', '1']).default('0'),
  /**
   * The web terminal (a shell on this machine, over a WebSocket). Empty: on only while HOST is a
   * loopback address. `1`: on even when HOST is not loopback (anyone who can reach the port gets a
   * shell; there is no login). `0`: always off.
   */
  ENABLE_TERMINAL: z.enum(['', '0', '1']).default(''),
  /**
   * Encrypts API keys saved in Staff connections. Empty: a random key is kept in
   * `<DATA_DIR>/secret.key`. Changing it makes saved keys unreadable.
   */
  SECRETS_KEY: z.string().default(''),
});

export type Config = z.infer<typeof schema> & { dataDir: string; dbPath: string; secretKeyFile: string };

/** Kept out of every child process: agent commands and the web terminal. */
export const SECRET_ENV_VARS = ['GITHUB_TOKEN', 'TELEGRAM_BOT_TOKEN', 'SECRETS_KEY'] as const;

/** The repository root, where `.env` lives and relative paths in it are resolved from. */
export const ROOT_DIR = path.resolve(import.meta.dirname, '../../..');

/**
 * Loads `.env` from the repository root. Variables already set in the environment win.
 * Secrets are then removed from process.env so agent commands (which inherit it) can't read them;
 * the server keeps them in the returned config only.
 */
export function loadEnv(): Config {
  const file = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(file)) process.loadEnvFile(file);
  const config = loadConfig(process.env, ROOT_DIR);
  for (const secret of SECRET_ENV_VARS) delete process.env[secret];
  return config;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, baseDir = process.cwd()): Config {
  const parsed = schema.parse(env);
  const dataDir = path.resolve(baseDir, parsed.DATA_DIR);
  return {
    ...parsed,
    dataDir,
    dbPath: path.join(dataDir, 'control-room.db'),
    secretKeyFile: path.join(dataDir, 'secret.key'),
  };
}
