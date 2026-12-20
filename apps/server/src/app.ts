import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { AppContext } from './context';
import { apiRoutes } from './routes/api';
import { githubAppRoutes } from './routes/github-apps';
import { staffRoutes } from './routes/staff';
import { terminalRoutes, type TerminalOptions } from './routes/terminal';
import { LocalRepoError } from './services/local-repo';

const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');

export async function buildApp(
  ctx: AppContext,
  opts: { serveWeb?: boolean; terminal?: TerminalOptions } = {},
) {
  const app = Fastify({ logger: false });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply
        .code(400)
        .send({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    }
    if (err instanceof LocalRepoError) return reply.code(400).send({ error: err.message, code: err.code });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) console.error(err);
    return reply.code(status).send({ error: err instanceof Error ? err.message : 'Error' });
  });

  await app.register(async (api) => apiRoutes(api, ctx));
  await app.register(async (api) => staffRoutes(api, ctx));
  await app.register(async (api) => githubAppRoutes(api, ctx));
  await app.register(async (api) => terminalRoutes(api, ctx, opts.terminal));

  if (opts.serveWeb && fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false });
    // Client-side routes fall back to index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
