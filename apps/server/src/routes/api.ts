import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  isLocalRepo,
  THINKING_EFFORTS,
  TASK_LIMITS,
  normalizeModelChoice,
  supportsModelEffort,
  type ProjectDetail,
  type ProjectSummary,
  type Overview,
  type LocalRepoCheck,
} from '@control-room/shared';
import type { AppContext } from '../context';
import { ensureTeam, setProjectStaff } from '../services/team';
import { answerDecision, DecisionError } from '../services/decisions';
import { checkLocalRepo, listDirs, LocalRepoError, prepareLocalRepo } from '../services/local-repo';
import { planFilename, planMarkdown } from '../services/plan-markdown';

const providerChoice = z
  .object({
    provider: z.enum(['claude', 'codex', 'gemini', 'mock']),
    model: z.string().max(200).optional(),
    effort: z.enum(THINKING_EFFORTS).optional(),
  })
  .transform(normalizeModelChoice)
  .refine(supportsModelEffort, {
    message: 'This model does not support the selected thinking effort',
  });

const settingsPatch = z
  .object({
    maxConcurrency: z.number().int().min(1).max(20),
    developerCount: z.number().int().min(1).max(20),
    testCommand: z.string().max(500),
    setupCommand: z.string().max(500),
    mergeRules: z
      .object({
        autoMerge: z.boolean(),
        askBeforeEveryMerge: z.boolean(),
        holdOnBuildConfig: z.boolean(),
        holdOnNewDependency: z.boolean(),
        holdOnInterfaceChange: z.boolean(),
        maxReviewRounds: z.number().int().min(1).max(10),
        buildConfigPatterns: z.array(z.string().max(200)).max(100),
      })
      .partial(),
    providers: z
      .object({
        planner: providerChoice,
        developer: providerChoice,
        qa: providerChoice,
        reviewer: providerChoice,
      })
      .partial(),
  })
  .partial();

const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** GitHub owner/name, or an absolute path (or ~/path) to a git repository on this machine. */
const repoField = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine((v) => repoPattern.test(v) || isLocalRepo(v) || v === '~' || v.startsWith('~/'), {
    message: 'Use owner/name for GitHub, or the absolute path of a local folder',
  });
const isLocalInput = (v: string) => isLocalRepo(v) || v === '~' || v.startsWith('~/');

const createProjectBody = z.object({
  name: z.string().trim().min(1).max(120),
  brief: z.string().trim().min(1).max(50000),
  repo: repoField,
  /** Default: main on GitHub; the checked-out branch for a local folder. */
  baseBranch: z.string().trim().min(1).max(200).optional(),
  settings: settingsPatch.optional(),
  generatePlan: z.boolean().default(true),
  /** Explore ideas first; explicit Start planning moves out of discussion. */
  discussFirst: z.boolean().default(false),
  /** Local folder only: `git init` it (or make the first commit) when it has no commits yet. */
  initGit: z.boolean().default(false),
  /** Staff members on the team; roles left out get the default team. */
  staffIds: z.array(z.string()).max(50).default([]),
});

const updateProjectBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  brief: z.string().trim().min(1).max(50000).optional(),
  repo: repoField.optional(),
  baseBranch: z.string().trim().min(1).max(200).optional(),
  running: z.boolean().optional(),
  settings: settingsPatch.optional(),
});

const createTaskBody = z.object({
  title: z.string().trim().min(1).max(TASK_LIMITS.title),
  body: z.string().max(TASK_LIMITS.body).default(''),
  acceptanceCriteria: z
    .array(z.string().max(TASK_LIMITS.criterion))
    .max(TASK_LIMITS.acceptanceCriteria)
    .default([]),
  milestoneId: z.string().nullable().default(null),
});

const editTaskBody = z.object({
  title: z.string().trim().min(1).max(TASK_LIMITS.title).optional(),
  body: z.string().max(TASK_LIMITS.body).optional(),
  acceptanceCriteria: z
    .array(z.string().max(TASK_LIMITS.criterion))
    .max(TASK_LIMITS.acceptanceCriteria)
    .optional(),
});

const answerBody = z.object({
  optionIndex: z.number().int().min(0),
  note: z.string().max(5000).default(''),
});

const planMessageBody = z.object({ content: z.string().trim().min(1).max(5000) });

const settingsBody = z
  .object({
    telegramBotToken: z.string().max(200),
    telegramChatId: z.string().max(100),
    appUrl: z.string().max(500),
  })
  .partial();

function notFound(reply: FastifyReply, what: string) {
  return reply.code(404).send({ error: `${what} not found` });
}

export async function apiRoutes(app: FastifyInstance, ctx: AppContext) {
  const { store, hooks } = ctx;
  app.addHook('preHandler', async (req, reply) => {
    if (req.method === 'GET') return;
    const id = (req.params as { id?: string }).id;
    if (!id) return;
    const url = req.routeOptions.url ?? '';
    const projectId = url.startsWith('/api/projects/')
      ? id
      : url.startsWith('/api/tasks/')
        ? store.getTask(id)?.projectId
        : url.startsWith('/api/decisions/')
          ? store.getDecision(id)?.projectId
          : undefined;
    if (projectId && hooks.isProjectDeleting?.(projectId))
      return reply.code(409).send({ error: 'Project deletion is in progress' });
  });

  const summary = (id: string): ProjectSummary => ({
    ...store.getProject(id)!,
    stats: store.projectStats(id),
  });

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/overview', async (): Promise<Overview> => {
    const projects = store.listProjects();
    const stats = projects.map((p) => store.projectStats(p.id));
    return {
      decisionsOpen: stats.reduce((s, x) => s + x.decisionsOpen, 0),
      agentsWorking: stats.reduce((s, x) => s + x.agentsWorking, 0),
    };
  });

  /* ---------- projects ---------- */

  app.get('/api/projects', async () => store.listProjects().map((p) => summary(p.id)));

  app.post('/api/projects', async (req, reply) => {
    const { initGit, discussFirst, staffIds, ...body } = createProjectBody.parse(req.body);
    if (discussFirst && !hooks.discussPlan) return reply.code(501).send({ error: 'Planner not available' });
    const missing = staffIds.find((id) => !store.getStaff(id));
    if (missing) return reply.code(400).send({ error: 'A chosen staff member no longer exists' });
    if (staffIds.filter((id) => store.getStaff(id)?.role === 'planner').length > 1)
      return reply.code(400).send({ error: 'A project has one planner; pick only one' });
    const target = isLocalInput(body.repo)
      ? await prepareLocalRepo(body.repo, { baseBranch: body.baseBranch, initGit })
      : { repo: body.repo, baseBranch: body.baseBranch ?? 'main' };
    const project = store.createProject({ ...body, ...target });
    if (staffIds.length) setProjectStaff(store, project, staffIds, ctx.hooks.isAgentBusy);
    else ensureTeam(store, project, ctx.hooks.isAgentBusy);
    if (discussFirst && hooks.discussPlan) {
      store.updateProject(project.id, { status: 'discussing' });
      void hooks.discussPlan(project.id);
    } else if (body.generatePlan && hooks.generatePlan) {
      store.updateProject(project.id, { status: 'planning' });
      void hooks.generatePlan(project.id);
    }
    return reply.code(201).send(summary(project.id));
  });

  app.get<{ Params: { id: string } }>(
    '/api/projects/:id',
    async (req, reply): Promise<ProjectDetail | void> => {
      const project = store.getProject(req.params.id);
      if (!project) return notFound(reply, 'Project');
      return {
        project,
        stats: store.projectStats(project.id),
        agents: store.listAgents(project.id),
        milestones: store.listMilestones(project.id),
        tasks: store.listTasks(project.id),
        decisions: store.listDecisions({ projectId: project.id }),
        events: store.listEvents(project.id, 200),
        staff: store.listStaff().filter((m) => m.projectIds.includes(project.id)),
        limits: hooks.usageLimits?.(project.id) ?? [],
      };
    },
  );

  app.post<{ Params: { id: string } }>('/api/projects/:id/usage-limits/retry', async (req, reply) => {
    if (!store.getProject(req.params.id)) return notFound(reply, 'Project');
    const { limitId } = z.object({ limitId: z.string().min(1).max(500) }).parse(req.body);
    const limit = hooks.usageLimits?.(req.params.id).find((l) => l.id === limitId);
    if (!limit) return reply.code(409).send({ error: 'This usage limit is already over' });
    hooks.retryUsageLimit?.(limit.id);
    store.addEvent({
      projectId: req.params.id,
      type: 'usage.retry',
      message: `You asked the agents on ${limit.label} to try again now`,
    });
    return reply.code(204).send();
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    const before = store.getProject(req.params.id);
    if (!before) return notFound(reply, 'Project');
    const body = updateProjectBody.parse(req.body);
    if (
      ['planning', 'discussing', 'publishing'].includes(before.status) &&
      (body.brief !== undefined || body.repo !== undefined || body.baseBranch !== undefined)
    ) {
      return reply
        .code(409)
        .send({ error: 'Wait for the planner before changing the project brief or repository' });
    }
    const repo = body.repo ?? before.repo;
    if (isLocalInput(repo) && (body.repo !== undefined || body.baseBranch !== undefined)) {
      Object.assign(body, await prepareLocalRepo(repo, { baseBranch: body.baseBranch ?? before.baseBranch }));
    }
    const project = store.updateProject(before.id, body);
    if (body.settings?.developerCount !== undefined) ensureTeam(store, project, ctx.hooks.isAgentBusy);
    if (body.running !== undefined && body.running !== before.running) {
      store.addEvent({
        projectId: project.id,
        type: body.running ? 'project.resumed' : 'project.paused',
        message: body.running ? 'You resumed the agents' : 'You paused the agents',
      });
      if (body.running) hooks.onProjectResumed?.(project.id);
    }
    if (body.brief !== undefined && body.brief !== before.brief) {
      store.addEvent({ projectId: project.id, type: 'project.brief', message: 'You edited the brief' });
    }
    return summary(project.id);
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    if (!store.getProject(req.params.id)) return notFound(reply, 'Project');
    if (hooks.deleteProject) await hooks.deleteProject(req.params.id);
    else store.deleteProject(req.params.id);
    return reply.code(204).send();
  });

  /* ---------- plan ---------- */

  app.post<{ Params: { id: string } }>('/api/projects/:id/plan/stop', async (req, reply) => {
    const project = store.getProject(req.params.id);
    if (!project) return notFound(reply, 'Project');
    if (!['planning', 'discussing'].includes(project.status))
      return reply.code(409).send({ error: 'The planner is not running' });
    if (!hooks.stopPlanner) return reply.code(501).send({ error: 'Not available' });
    await hooks.stopPlanner(project.id);
    return summary(project.id);
  });

  app.get('/api/planner/notifications', async () => store.listPlannerNotifications());

  app.get<{ Params: { id: string } }>('/api/projects/:id/plan/messages', async (req, reply) => {
    if (!store.getProject(req.params.id)) return notFound(reply, 'Project');
    return store.listPlanMessages(req.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/plan/messages', async (req, reply) => {
    const project = store.getProject(req.params.id);
    if (!project) return notFound(reply, 'Project');
    const { content } = planMessageBody.parse(req.body);
    if (!hooks.replyToPlan) return reply.code(501).send({ error: 'Planner not available' });
    if (project.status === 'publishing')
      return reply.code(409).send({ error: 'Plan approval is in progress' });
    if (project.status === 'planning' || project.status === 'discussing')
      return reply.code(409).send({ error: 'The planner is still working' });
    if (project.status === 'active' || project.status === 'done') {
      return reply.code(409).send({ error: 'The plan is already approved' });
    }
    if (store.listTasks(project.id).some((t) => t.status !== 'draft')) {
      return reply
        .code(409)
        .send({ error: 'The plan has already been published; retry approval before changing it' });
    }
    // Both writes happen before the first await, reserving a single planner turn per project.
    store.tx(() => {
      store.updateProject(project.id, {
        status: project.status === 'discussion' ? 'discussing' : 'planning',
      });
      store.addPlanMessage(project.id, 'user', content);
    });
    void hooks.replyToPlan(project.id);
    return reply.code(202).send(summary(project.id));
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/plan.md', async (req, reply) => {
    const project = store.getProject(req.params.id);
    if (!project) return notFound(reply, 'Project');
    const tasks = store.listTasks(project.id);
    if (!tasks.length) return reply.code(409).send({ error: 'Generate a plan before downloading it' });
    return reply
      .type('text/markdown; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${planFilename(project)}"`)
      .send(planMarkdown(project, store.listMilestones(project.id), tasks));
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/plan', async (req, reply) => {
    const project = store.getProject(req.params.id);
    if (!project) return notFound(reply, 'Project');
    if (!hooks.generatePlan) return reply.code(501).send({ error: 'Planner not available' });
    if (project.status === 'publishing')
      return reply.code(409).send({ error: 'Plan approval is in progress' });
    if (project.status === 'planning') return reply.code(409).send({ error: 'Already planning' });
    if (store.isPlanWaiting(project.id) || project.status === 'plan_waiting') {
      return reply
        .code(409)
        .send({ error: 'Answer the planner’s question in chat before generating a plan' });
    }
    if (project.status === 'active' || project.status === 'done') {
      return reply.code(409).send({ error: 'The plan is already approved' });
    }
    if (store.listTasks(project.id).some((t) => t.status !== 'draft')) {
      return reply
        .code(409)
        .send({ error: 'The plan has already been published; retry approval before changing it' });
    }
    store.updateProject(project.id, { status: 'planning' });
    void hooks.generatePlan(project.id);
    return reply.code(202).send(summary(project.id));
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/plan/approve', async (req, reply) => {
    const project = store.getProject(req.params.id);
    if (!project) return notFound(reply, 'Project');
    if (project.status !== 'plan_review' || store.isPlanWaiting(project.id))
      return reply.code(409).send({ error: 'No plan waiting for approval' });
    if (!hooks.approvePlan) return reply.code(501).send({ error: 'Planner not available' });
    await hooks.approvePlan(project.id);
    return summary(project.id);
  });

  /* ---------- tasks ---------- */

  app.get<{ Params: { id: string } }>('/api/projects/:id/tasks', async (req, reply) => {
    if (!store.getProject(req.params.id)) return notFound(reply, 'Project');
    return store.listTasks(req.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/tasks', async (req, reply) => {
    const project = store.getProject(req.params.id);
    if (!project) return notFound(reply, 'Project');
    if (['planning', 'discussion', 'discussing', 'publishing'].includes(project.status))
      return reply.code(409).send({ error: 'Wait for the planner before editing tasks' });
    const body = createTaskBody.parse(req.body);
    const active = project.status === 'active' || project.status === 'done';
    if (active && !hooks.createIssueForTask) return reply.code(501).send({ error: 'Not available' });
    const task = store.createTask({ projectId: project.id, ...body, status: 'draft' });
    store.addEvent({
      projectId: project.id,
      taskId: task.id,
      type: 'task.created',
      message: `You added a task: ${task.title}`,
    });
    if (active && hooks.createIssueForTask) {
      try {
        await hooks.createIssueForTask(task.id);
        store.updateTask(task.id, { status: 'ready' });
      } catch (error) {
        store.addEvent({
          projectId: project.id,
          taskId: task.id,
          type: 'task.publish_failed',
          message: `Could not publish task: ${(error as Error).message}`,
        });
        return reply
          .code(502)
          .send({ error: 'Task saved as planned. Retry publishing it from the task details.' });
      }
    }
    if (project.status === 'done') {
      // A finished project wakes up for new work.
      store.updateProject(project.id, { status: 'active', running: true });
      hooks.onProjectResumed?.(project.id);
    }
    return reply.code(201).send(store.getTask(task.id));
  });

  app.get<{ Params: { id: string } }>('/api/tasks/:id', async (req, reply) => {
    const task = store.getTask(req.params.id);
    return task ?? notFound(reply, 'Task');
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/publish', async (req, reply) => {
    const task = store.getTask(req.params.id);
    if (!task) return notFound(reply, 'Task');
    const project = store.getProject(task.projectId)!;
    if (task.status !== 'draft' || !['active', 'done'].includes(project.status))
      return reply.code(409).send({ error: 'Only planned tasks in an approved project can be published' });
    if (!hooks.createIssueForTask) return reply.code(501).send({ error: 'Not available' });
    await hooks.createIssueForTask(task.id);
    store.updateTask(task.id, { status: 'ready' });
    if (project.status === 'done') store.updateProject(project.id, { status: 'active', running: true });
    hooks.onProjectResumed?.(project.id);
    return store.getTask(task.id);
  });

  // Plan review: edit or drop tasks before they become GitHub issues.
  app.patch<{ Params: { id: string } }>('/api/tasks/:id', async (req, reply) => {
    const task = store.getTask(req.params.id);
    if (!task) return notFound(reply, 'Task');
    if (
      ['planning', 'discussion', 'discussing', 'publishing'].includes(
        store.getProject(task.projectId)?.status ?? '',
      )
    )
      return reply.code(409).send({ error: 'Wait for the planner before editing tasks' });
    if (task.status !== 'draft') return reply.code(409).send({ error: 'Only planned tasks can be edited' });
    return store.updateTask(task.id, editTaskBody.parse(req.body));
  });

  app.delete<{ Params: { id: string } }>('/api/tasks/:id', async (req, reply) => {
    const task = store.getTask(req.params.id);
    if (!task) return notFound(reply, 'Task');
    if (
      ['planning', 'discussion', 'discussing', 'publishing'].includes(
        store.getProject(task.projectId)?.status ?? '',
      )
    )
      return reply.code(409).send({ error: 'Wait for the planner before editing tasks' });
    if (task.status !== 'draft') return reply.code(409).send({ error: 'Only planned tasks can be removed' });
    store.deleteTask(task.id);
    for (const other of store.listTasks(task.projectId)) {
      if (other.dependsOn.includes(task.id))
        store.updateTask(other.id, { dependsOn: other.dependsOn.filter((d) => d !== task.id) });
    }
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/tasks/:id/cancel', async (req, reply) => {
    const task = store.getTask(req.params.id);
    if (!task) return notFound(reply, 'Task');
    if (!['ready', 'waiting', 'coding', 'qa', 'review'].includes(task.status))
      return reply.code(409).send({ error: 'Only unfinished published tasks can be cancelled' });
    if (!hooks.cancelTask) return reply.code(501).send({ error: 'Not available' });
    await hooks.cancelTask(task.id);
    return store.getTask(task.id);
  });

  /* ---------- decisions ---------- */

  app.get<{ Querystring: { projectId?: string; status?: string } }>('/api/decisions', async (req) => {
    const status = z.enum(['open', 'answered', 'cancelled']).optional().parse(req.query.status);
    return store.listDecisions({ projectId: req.query.projectId, status });
  });

  app.post<{ Params: { id: string } }>('/api/decisions/:id/answer', async (req, reply) => {
    const body = answerBody.parse(req.body);
    try {
      return await answerDecision(store, hooks, req.params.id, body.optionIndex, body.note);
    } catch (e) {
      if (e instanceof DecisionError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
  });

  /* ---------- events & runs ---------- */

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    '/api/projects/:id/events',
    async (req) => {
      const limit = Math.min(1000, Math.max(1, Number(req.query.limit ?? 200) || 200));
      return store.listEvents(req.params.id, limit);
    },
  );

  app.get<{ Params: { id: string } }>('/api/projects/:id/runs', async (req) => store.listRuns(req.params.id));

  /* ---------- local folders ---------- */

  // Folder picker for local-folder projects. Read-only: lists folder names, never file contents.
  app.get<{ Querystring: { path?: string } }>('/api/local/dirs', async (req, reply) => {
    const input = req.query.path?.trim();
    if (input && !isLocalInput(input)) return reply.code(400).send({ error: 'Use an absolute path' });
    try {
      return listDirs(input || undefined);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return reply.code(404).send({ error: `${input} does not exist` });
      if (code === 'ENOTDIR') return reply.code(400).send({ error: `${input} is not a folder` });
      if (code === 'EACCES' || code === 'EPERM')
        return reply.code(403).send({ error: `No permission to read ${input}` });
      throw e;
    }
  });

  // Whether a folder can be a project repository as it is (no changes made).
  app.get<{ Querystring: { path?: string } }>(
    '/api/local/check',
    async (req, reply): Promise<LocalRepoCheck | void> => {
      const input = req.query.path?.trim() ?? '';
      if (!isLocalInput(input)) return reply.code(400).send({ error: 'Use an absolute path' });
      try {
        return { ok: true, ...(await checkLocalRepo(input)) };
      } catch (e) {
        if (e instanceof LocalRepoError) return { ok: false, code: e.code, error: e.message };
        throw e;
      }
    },
  );

  /* ---------- settings ---------- */

  const maskSettings = () => {
    const s = store.getSettings();
    return { ...s, telegramBotToken: s.telegramBotToken ? '••••' + s.telegramBotToken.slice(-4) : '' };
  };

  app.get('/api/settings', async () => ({
    ...maskSettings(),
    github: { mode: ctx.config.GITHUB_MODE, tokenConfigured: ctx.config.GITHUB_TOKEN !== '' },
    providerOverride: ctx.config.AGENT_PROVIDER_OVERRIDE,
    telegram: { enabled: ctx.hooks.telegramEnabled?.() ?? false },
  }));

  app.post('/api/settings/telegram/test', async (_req, reply) => {
    if (!ctx.hooks.telegramEnabled?.())
      return reply.code(400).send({ error: 'Add a bot token and chat id first' });
    try {
      await ctx.hooks.sendTestMessage!();
      return { ok: true };
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });

  app.put('/api/settings', async (req) => {
    const body = settingsBody.parse(req.body);
    // The masked token comes back unchanged from the form; don't overwrite the real one with it.
    if (body.telegramBotToken?.startsWith('••••')) delete body.telegramBotToken;
    store.putSettings(body);
    return maskSettings();
  });

  /* ---------- live stream (SSE) ---------- */

  app.get('/api/stream', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');
    const unsubscribe = ctx.bus.subscribe((event) => {
      res.write(`id: ${event.id}\ndata: ${JSON.stringify({ event })}\n\n`);
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.raw.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  });
}
