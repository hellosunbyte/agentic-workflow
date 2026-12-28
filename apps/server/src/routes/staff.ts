import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CONNECTION_KINDS,
  connectionPreset,
  engineAccepts,
  ENGINE_LABEL,
  normalizeModelChoice,
  STAFF_ENGINES,
  STAFF_LIMITS,
  supportsModelEffort,
  THINKING_EFFORTS,
  type Connection,
  type RemoteModel,
  type StaffMemberInput,
} from '@control-room/shared';
import { secretsFor, type AppContext } from '../context';
import { listModels } from '../lib/openai-compat';
import { keyHint } from '../lib/secrets';
import type { RunConnection } from '../providers';
import { assertStaffIdle, refreshTeams, setProjectStaff, TeamError } from '../services/team';

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      return ['http:', 'https:'].includes(new URL(v).protocol);
    } catch {
      return false;
    }
  }, 'Use an http(s) URL, e.g. https://openrouter.ai/api/v1');

const connectionBody = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(CONNECTION_KINDS),
  /** Empty = the preset's URL. */
  baseUrl: z.union([httpUrl, z.literal('')]).default(''),
  apiKey: z.string().trim().max(1000).default(''),
});

const connectionPatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  kind: z.enum(CONNECTION_KINDS).optional(),
  baseUrl: z.union([httpUrl, z.literal('')]).optional(),
  /** Absent keeps the saved key; '' removes it. */
  apiKey: z.string().trim().max(1000).optional(),
});

const testBody = z.object({
  /** Test a saved connection, optionally with edits not saved yet. */
  id: z.string().optional(),
  kind: z.enum(CONNECTION_KINDS),
  baseUrl: z.union([httpUrl, z.literal('')]).default(''),
  apiKey: z.string().trim().max(1000).optional(),
});

const memberBody = z.object({
  name: z.string().trim().min(1).max(STAFF_LIMITS.name),
  role: z.enum(['planner', 'developer', 'qa', 'reviewer']),
  title: z.string().trim().max(STAFF_LIMITS.title).default(''),
  engine: z.enum(STAFF_ENGINES as [string, ...string[]]).transform((v) => v as StaffMemberInput['engine']),
  connectionId: z.string().nullable().default(null),
  model: z.string().trim().max(STAFF_LIMITS.model).default(''),
  effort: z.enum(THINKING_EFFORTS).optional(),
  instructions: z.string().max(STAFF_LIMITS.instructions).default(''),
});

const projectStaffBody = z.object({ staffIds: z.array(z.string()).max(50) });

const MODELS_TTL_MS = 10 * 60_000;

export async function staffRoutes(app: FastifyInstance, ctx: AppContext) {
  const { store } = ctx;
  const secrets = () => secretsFor(ctx);
  const busy = (agentId: string) => ctx.hooks.isAgentBusy?.(agentId) ?? false;
  const modelCache = new Map<string, { at: number; version: string; models: RemoteModel[] }>();

  const fail = (status: number, message: string): never => {
    throw new TeamError(message, status);
  };
  const runConnection = (c: Connection, apiKeyOverride?: string): RunConnection => {
    let apiKey = apiKeyOverride ?? '';
    if (apiKeyOverride === undefined) {
      try {
        apiKey = secrets().decrypt(store.getConnectionKey(c.id));
      } catch {
        fail(409, `The saved key for ${c.name} can't be read (secret key changed?); enter it again`);
      }
    }
    return { kind: c.kind, baseUrl: c.baseUrl, apiKey };
  };
  const membersUsing = (connectionId: string) =>
    store.listStaff().filter((m) => m.connectionId === connectionId);

  /** Engine, connection, model and effort fit together. */
  const validateMember = (input: StaffMemberInput, selfId?: string) => {
    const clash = store
      .listStaff()
      .find((m) => m.id !== selfId && m.name.toLowerCase() === input.name.toLowerCase());
    if (clash) fail(409, `There is already a staff member called ${clash.name}`);
    if (input.connectionId) {
      const c = store.getConnection(input.connectionId) ?? fail(400, 'That connection no longer exists');
      if (!engineAccepts(input.engine, c.kind))
        fail(
          400,
          `${ENGINE_LABEL[input.engine]} can't run on a ${connectionPreset(c.kind).label} connection`,
        );
    }
    if (input.engine === 'api') {
      if (!input.connectionId) fail(400, 'Pick a connection for an API model');
      if (!input.model) fail(400, 'Pick a model for an API model');
    } else if (input.engine === 'mock') {
      input.connectionId = null;
      input.model = '';
      delete input.effort;
    } else {
      const choice = normalizeModelChoice({
        provider: input.engine,
        model: input.model,
        effort: input.effort,
      });
      if (!supportsModelEffort(choice)) fail(400, 'This model does not support the selected thinking effort');
      input.model = choice.model ?? '';
      if (choice.effort) input.effort = choice.effort;
    }
    if (!input.effort) delete input.effort;
  };

  /* ---------- connections ---------- */

  /** A saved key only ever goes to the server it was saved for; a new provider or URL needs it typed again. */
  const sameServer = (saved: Connection, kind: string, baseUrl: string) => {
    const trim = (u: string) => u.trim().replace(/\/+$/, '');
    return saved.kind === kind && trim(saved.baseUrl) === trim(baseUrl);
  };

  app.get('/api/connections', async () => store.listConnections());

  app.post('/api/connections', async (req, reply) => {
    const body = connectionBody.parse(req.body);
    const preset = connectionPreset(body.kind);
    const baseUrl = body.baseUrl || preset.baseUrl;
    if (!baseUrl) fail(400, 'Enter the API base URL');
    if (!body.apiKey && !preset.keyOptional) fail(400, `Enter your ${preset.label} API key`);
    const c = store.createConnection({
      name: body.name,
      kind: body.kind,
      baseUrl,
      apiKeyEnc: secrets().encrypt(body.apiKey),
      keyHint: keyHint(body.apiKey),
    });
    return reply.code(201).send(c);
  });

  app.patch<{ Params: { id: string } }>('/api/connections/:id', async (req) => {
    const before = store.getConnection(req.params.id) ?? fail(404, 'Connection not found');
    const body = connectionPatch.parse(req.body);
    const kind = body.kind ?? before.kind;
    const baseUrl = body.baseUrl === '' ? connectionPreset(kind).baseUrl : (body.baseUrl ?? before.baseUrl);
    if (!baseUrl) fail(400, 'Enter the API base URL');
    if (before.hasKey && body.apiKey === undefined && !sameServer(before, kind, baseUrl))
      fail(400, 'The provider or URL changed, so enter the API key again (or remove it)');
    if (kind !== before.kind) {
      const misfit = membersUsing(before.id).find((m) => !engineAccepts(m.engine, kind));
      if (misfit)
        fail(409, `${misfit.name} runs ${ENGINE_LABEL[misfit.engine]}, which can't use this provider type`);
    }
    modelCache.delete(before.id);
    // A new key or server is another account: the old one's usage limit no longer applies.
    if (body.apiKey !== undefined || !sameServer(before, kind, baseUrl))
      ctx.hooks.retryUsageLimit?.(`connection:${before.id}`);
    return store.updateConnection(before.id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      kind,
      baseUrl,
      ...(body.apiKey !== undefined
        ? { apiKeyEnc: secrets().encrypt(body.apiKey), keyHint: keyHint(body.apiKey) }
        : {}),
    });
  });

  app.delete<{ Params: { id: string } }>('/api/connections/:id', async (req, reply) => {
    const c = store.getConnection(req.params.id) ?? fail(404, 'Connection not found');
    const users = membersUsing(c.id);
    if (users.length)
      fail(
        409,
        `${users.map((m) => m.name).join(', ')} still use ${c.name}; move them to another connection first`,
      );
    store.deleteConnection(c.id);
    modelCache.delete(c.id);
    return reply.code(204).send();
  });

  /** Checks a key and URL by listing models; works before saving, too. */
  app.post('/api/connections/test', async (req) => {
    const body = testBody.parse(req.body);
    const saved = body.id ? (store.getConnection(body.id) ?? fail(404, 'Connection not found')) : null;
    const baseUrl = body.baseUrl || connectionPreset(body.kind).baseUrl;
    if (!baseUrl) fail(400, 'Enter the API base URL');
    if (saved && body.apiKey === undefined && !sameServer(saved, body.kind, baseUrl))
      return {
        ok: false,
        error: 'The provider or URL changed, so the saved key is not sent. Enter the API key to test it.',
      };
    const conn =
      saved && body.apiKey === undefined
        ? { ...runConnection(saved), kind: body.kind, baseUrl }
        : { kind: body.kind, baseUrl, apiKey: body.apiKey ?? '' };
    try {
      const models = await listModels(conn);
      return { ok: true, models: models.length };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  app.get<{ Params: { id: string }; Querystring: { refresh?: string } }>(
    '/api/connections/:id/models',
    async (req) => {
      const c = store.getConnection(req.params.id) ?? fail(404, 'Connection not found');
      const cached = modelCache.get(c.id);
      if (
        cached &&
        cached.version === c.updatedAt &&
        !req.query.refresh &&
        Date.now() - cached.at < MODELS_TTL_MS
      )
        return cached.models;
      try {
        const models = await listModels(runConnection(c));
        modelCache.set(c.id, { at: Date.now(), version: c.updatedAt, models });
        return models;
      } catch (e) {
        if (e instanceof TeamError) throw e;
        return fail(502, `Couldn't list models from ${c.name}: ${(e as Error).message}`);
      }
    },
  );

  /* ---------- staff ---------- */

  app.get('/api/staff', async () => store.listStaff());

  app.get<{ Params: { id: string } }>('/api/staff/:id', async (req) => {
    return store.getStaff(req.params.id) ?? fail(404, 'Staff member not found');
  });

  app.post('/api/staff', async (req, reply) => {
    const input = memberBody.parse(req.body) as StaffMemberInput;
    validateMember(input);
    return reply.code(201).send(store.createStaff(input));
  });

  app.put<{ Params: { id: string } }>('/api/staff/:id', async (req) => {
    const before = store.getStaff(req.params.id) ?? fail(404, 'Staff member not found');
    const input = memberBody.parse(req.body) as StaffMemberInput;
    validateMember(input, before.id);
    if (input.role !== before.role) {
      assertStaffIdle(store, before.id, 'change their role', busy);
      if (input.role === 'planner') {
        for (const pid of before.projectIds) {
          const other = store.listAgents(pid).find((a) => a.role === 'planner' && a.staffId);
          if (other)
            fail(
              409,
              `${store.getProject(pid)?.name ?? 'A project'} already has ${other.name} as its planner`,
            );
        }
      }
    }
    const member = store.tx(() => {
      const m = store.updateStaff(before.id, input);
      if (input.role !== before.role) refreshTeams(store, before.projectIds, busy);
      return m;
    });
    return member;
  });

  app.delete<{ Params: { id: string } }>('/api/staff/:id', async (req, reply) => {
    const member = store.getStaff(req.params.id) ?? fail(404, 'Staff member not found');
    assertStaffIdle(store, member.id, 'remove them', busy);
    store.tx(() => {
      store.deleteStaff(member.id);
      refreshTeams(store, member.projectIds, busy);
    });
    return reply.code(204).send();
  });

  /* ---------- project teams ---------- */

  app.put<{ Params: { id: string } }>('/api/projects/:id/staff', async (req) => {
    const project = store.getProject(req.params.id) ?? fail(404, 'Project not found');
    const { staffIds } = projectStaffBody.parse(req.body);
    setProjectStaff(store, project, staffIds, busy);
    return store.listAgents(project.id);
  });
}
