import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  GITHUB_APP_NAME_MAX,
  githubAppPermissions,
  isLocalRepo,
  type AgentRole,
  type GitHubApp,
  type GitHubAppTest,
} from '@control-room/shared';
import { githubAppsFor, secretsFor, type AppContext } from '../context';
import { convertManifest, fetchApp, isRsaPrivateKey, type AppInfo } from '../github/apps';
import { listDefaultAgents, TeamError } from '../services/team';

const role = z.enum(['planner', 'developer', 'qa', 'reviewer']);

/** The agent to connect once its App exists. */
const target = z.union([
  z.object({ staffId: z.string() }),
  z.object({ role, name: z.string().trim().min(1).max(60) }),
]);
type Target = z.infer<typeof target>;

const manualBody = z.object({
  appId: z.string().trim().regex(/^\d+$/, 'The App ID is a number'),
  privateKey: z.string().trim().max(10_000),
  assignTo: target.optional(),
});

const manifestBody = z.object({
  name: z.string().trim().min(1).max(GITHUB_APP_NAME_MAX),
  /** Empty = the App belongs to your personal account. */
  organization: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{0,39}$/, 'Use the organization’s GitHub name')
    .default(''),
  roles: z.array(role).min(1),
  /** Where the browser is, so GitHub can send it back. */
  origin: z
    .string()
    .max(300)
    .regex(/^https?:\/\/[^/?#@\s]+$/, 'Not an origin'),
  assignTo: target.optional(),
});

const defaultAgentBody = z.object({ role, name: z.string(), githubAppId: z.string().nullable() });

/** GitHub gives an hour to finish creating an App. */
const STATE_TTL_MS = 60 * 60_000;

export async function githubAppRoutes(app: FastifyInstance, ctx: AppContext) {
  const { store } = ctx;

  const fail = (status: number, message: string): never => {
    throw new TeamError(message, status);
  };
  const find = (id: string) => store.getGitHubApp(id) ?? fail(404, 'GitHub App not found');
  const isDefaultAgent = (r: AgentRole, name: string) =>
    listDefaultAgents(store).some((a) => a.role === r && a.name === name);

  const save = (info: AppInfo, privateKey: string, assignTo?: Target): GitHubApp =>
    store.tx(() => {
      const saved = store.saveGitHubApp({
        appId: info.appId,
        name: info.name,
        slug: info.slug,
        url: info.url,
        owner: info.owner,
        privateKeyEnc: secretsFor(ctx).encrypt(privateKey),
      });
      // The agent may be gone by the time GitHub redirects back; the App is still worth keeping.
      if (assignTo && 'staffId' in assignTo) {
        if (store.getStaff(assignTo.staffId)) store.setStaffGitHubApp(assignTo.staffId, saved.id);
      } else if (assignTo && isDefaultAgent(assignTo.role, assignTo.name)) {
        store.setDefaultAgentGitHubApp(assignTo.role, assignTo.name, saved.id);
      }
      return saved;
    });

  app.get('/api/github-apps', async () => store.listGitHubApps());

  /** An App created on GitHub by hand. Sending a saved App ID again replaces its key. */
  app.post('/api/github-apps', async (req, reply) => {
    const body = manualBody.parse(req.body);
    if (!isRsaPrivateKey(body.privateKey))
      fail(400, 'Paste the whole private key file (.pem), including the BEGIN and END lines');
    const info = await fetchApp(body.appId, body.privateKey).catch((e: Error & { status?: number }) =>
      e.status === 401 || e.status === 404
        ? fail(400, 'GitHub did not accept this App ID and private key together')
        : fail(502, e.message),
    );
    return reply.code(201).send(save(info, body.privateKey, body.assignTo));
  });

  /** What the browser posts to GitHub to create an App with everything filled in. */
  app.post('/api/github-apps/manifest', async (req) => {
    const body = manifestBody.parse(req.body);
    // Unguessable, single-use: ties GitHub's redirect to a flow started here.
    const state = randomBytes(24).toString('base64url');
    store.startGitHubAppFlow(
      state,
      Date.now() + STATE_TTL_MS,
      body.assignTo ? JSON.stringify(body.assignTo) : null,
    );
    const settings = body.organization ? `organizations/${body.organization}/settings` : 'settings';
    return {
      action: `https://github.com/${settings}/apps/new?state=${state}`,
      manifest: {
        name: body.name,
        url: body.origin,
        redirect_url: `${body.origin}/api/github-apps/callback`,
        setup_url: `${body.origin}/staff/github?installed=1`,
        public: false,
        default_permissions: githubAppPermissions(body.roles),
        default_events: [],
      },
    };
  });

  /** GitHub sends the browser here after the App is created; next stop is installing it. */
  app.get<{ Querystring: { code?: unknown; state?: unknown } }>(
    '/api/github-apps/callback',
    async (req, reply) => {
      const { code, state } = req.query;
      const back = (error: string) =>
        reply.redirect(
          `/staff/github?error=${encodeURIComponent(
            `${error} If the App is already on GitHub, generate a private key in its settings there and add it with “Use an existing App”.`,
          )}`,
        );
      const flow = typeof state === 'string' ? store.takeGitHubAppFlow(state) : null;
      if (!flow || typeof code !== 'string' || !code)
        return back('This GitHub link has expired or was already used.');
      try {
        const { info, privateKey } = await convertManifest(code);
        const saved = save(
          info,
          privateKey,
          flow.assignTo ? target.parse(JSON.parse(flow.assignTo)) : undefined,
        );
        return reply.redirect(`${saved.url}/installations/new`);
      } catch (e) {
        return back(`GitHub could not finish creating the App: ${(e as Error).message}.`);
      }
    },
  );

  /** Checks the key, where the App is installed, and whether its agents can do their jobs. */
  app.post<{ Params: { id: string } }>('/api/github-apps/:id/test', async (req): Promise<GitHubAppTest> => {
    const saved = find(req.params.id);
    const agents = [...listDefaultAgents(store), ...store.listStaff()].filter(
      (a) => a.githubAppId === saved.id,
    );
    const repos = new Set(
      agents
        .flatMap((a) => a.projectIds)
        .map((id) => store.getProject(id)?.repo ?? '')
        .filter((r) => r && !isLocalRepo(r)),
    );
    try {
      const { granted, accounts, missingRepos } = await githubAppsFor(ctx).inspect(saved, [...repos]);
      const missingPermissions = Object.entries(githubAppPermissions(agents.map((a) => a.role)))
        .filter(([k, need]) => granted.some((p) => p[k] !== 'write' && p[k] !== need))
        .map(([k, need]) => `${k.replace('_', ' ')}: ${need}`);
      return { ok: true, accounts, missingRepos, missingPermissions };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  app.delete<{ Params: { id: string } }>('/api/github-apps/:id', async (req, reply) => {
    const saved = find(req.params.id);
    // Extra developers no project asks for any more are not listed in Staff, so just let them go.
    const listed = [...listDefaultAgents(store), ...store.listStaff()].filter(
      (a) => a.githubAppId === saved.id,
    );
    if (listed.length)
      fail(409, `${listed.map((a) => a.name).join(', ')} still use ${saved.name}; disconnect them first`);
    store.tx(() => {
      for (const a of store.listDefaultAgentApps())
        if (a.githubAppId === saved.id) store.setDefaultAgentGitHubApp(a.role, a.name, null);
      store.deleteGitHubApp(saved.id);
    });
    githubAppsFor(ctx).forget(saved.id);
    return reply.code(204).send();
  });

  /* ---------- the default team ---------- */

  app.get('/api/staff/defaults', async () => listDefaultAgents(store));

  app.put('/api/staff/defaults', async (req) => {
    const body = defaultAgentBody.parse(req.body);
    if (!isDefaultAgent(body.role, body.name)) fail(404, 'Default agent not found');
    if (body.githubAppId && !store.getGitHubApp(body.githubAppId))
      fail(400, 'That GitHub App no longer exists');
    store.setDefaultAgentGitHubApp(body.role, body.name, body.githubAppId);
    return listDefaultAgents(store).find((a) => a.role === body.role && a.name === body.name);
  });
}
