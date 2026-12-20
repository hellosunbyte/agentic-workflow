import {
  agentName,
  defaultSettings,
  ROLE_LABEL,
  type Agent,
  type AgentRole,
  type DefaultAgent,
  type Project,
} from '@control-room/shared';
import type { Store } from '../db/store';

/** Carries an HTTP status the app's error handler sends (`statusCode`). */
export class TeamError extends Error {
  constructor(
    message: string,
    readonly statusCode = 409,
  ) {
    super(message);
  }
}

const ROLES: AgentRole[] = ['planner', 'developer', 'qa', 'reviewer'];

/**
 * Whether the engine has work in hand for an agent. The database status lags behind it (a run is
 * starting before the agent is marked working), so removals check both.
 */
export type BusyCheck = (agentId: string) => boolean;

/**
 * Only an agent with nothing in hand, in the database or in memory, may be removed from a team.
 * A planner waiting for your answer counts as free: the plan conversation belongs to the project,
 * so whichever planner remains picks up the reply.
 */
export const isRemovable = (a: Agent, busy?: BusyCheck) =>
  (a.status === 'idle' || (a.role === 'planner' && a.status === 'waiting')) &&
  !a.currentTaskId &&
  !busy?.(a.id);

/**
 * Makes sure every role has someone. A role with Staff members assigned is staffed by them
 * alone; other roles get the auto-created team (a planner, N developers, a QA agent and a reviewer).
 * Auto agents are only removed while idle; a busy one is removed when it finishes (the dispatcher
 * calls this again then, and gives it no new work meanwhile).
 */
export function ensureTeam(store: Store, project: Project, busy?: BusyCheck): void {
  const agents = store.listAgents(project.id);
  for (const role of ROLES) {
    const staffed = agents.some((a) => a.role === role && a.staffId);
    const auto = agents.filter((a) => a.role === role && !a.staffId);
    if (staffed) {
      for (const a of auto) if (isRemovable(a, busy)) store.deleteAgent(a.id);
      continue;
    }
    const want = role === 'developer' ? project.settings.developerCount : 1;
    for (let i = auto.length; i < want; i++)
      store.createAgent({ projectId: project.id, role, name: agentName(role, i), position: i });
    // Shrink: remove idle auto agents beyond the configured count, newest first.
    for (const extra of auto.slice(want).reverse()) if (isRemovable(extra, busy)) store.deleteAgent(extra.id);
  }
}

/**
 * Sets which Staff members work on a project. Removing a member who is busy there is refused,
 * so no running turn loses its agent.
 */
export function setProjectStaff(store: Store, project: Project, staffIds: string[], busy?: BusyCheck): void {
  const wanted = new Set(staffIds);
  const members = [...wanted].map((id) => {
    const m = store.getStaff(id);
    if (!m) throw new TeamError(`Staff member ${id} not found`, 404);
    return m;
  });
  if (members.filter((m) => m.role === 'planner').length > 1)
    throw new TeamError('A project has one planner; pick only one', 400);

  const agents = store.listAgents(project.id);
  const leaving = agents.filter((a) => a.staffId && !wanted.has(a.staffId));
  const held = leaving.find((a) => !isRemovable(a, busy));
  if (held)
    throw new TeamError(`${held.name} is busy on this project; wait or pause it before removing them`);
  const present = new Set(agents.map((a) => a.staffId).filter(Boolean));

  store.tx(() => {
    for (const a of leaving) store.deleteAgent(a.id);
    members.forEach((m, i) => {
      if (!present.has(m.id))
        store.createAgent({ projectId: project.id, role: m.role, name: m.name, staffId: m.id, position: i });
    });
    ensureTeam(store, project, busy);
  });
  const names = members.map((m) => `${m.name} (${ROLE_LABEL[m.role]})`).join(', ');
  store.addEvent({
    projectId: project.id,
    type: 'project.team',
    message: names ? `Team from Staff: ${names}` : 'Team from Staff cleared; using the default team',
  });
}

/** Before a member's role changes or they are deleted: refuse while any project has them busy. */
export function assertStaffIdle(store: Store, staffId: string, action: string, busy?: BusyCheck): void {
  const held = store.listStaffAgents(staffId).find((a) => !isRemovable(a, busy));
  if (held) {
    const project = store.getProject(held.projectId);
    throw new TeamError(
      `${held.name} is busy on ${project?.name ?? 'a project'}; wait or pause it before you ${action}`,
    );
  }
}

/** After a member's role changed or they left: refill the teams they were on. */
export function refreshTeams(store: Store, projectIds: string[], busy?: BusyCheck): void {
  for (const id of new Set(projectIds)) {
    const p = store.getProject(id);
    if (p) ensureTeam(store, p, busy);
  }
}

/**
 * The auto-created team as Staff lists it: the usual line-up, plus the extra developers of any
 * project that asks for more. The same name in two projects is the same agent here.
 */
export function listDefaultAgents(store: Store): DefaultAgent[] {
  const projects = store.listProjects();
  const developers = Math.max(
    defaultSettings().developerCount,
    ...projects.map((p) => p.settings.developerCount),
  );
  const apps = store.listDefaultAgentApps();
  const auto = projects.flatMap((p) => store.listAgents(p.id).filter((a) => !a.staffId));
  return ROLES.flatMap((role) =>
    Array.from({ length: role === 'developer' ? developers : 1 }, (_, i) => {
      const name = agentName(role, i);
      const same = (a: { role: AgentRole; name: string }) => a.role === role && a.name === name;
      return {
        role,
        name,
        githubAppId: apps.find(same)?.githubAppId ?? null,
        projectIds: [...new Set(auto.filter(same).map((a) => a.projectId))],
      };
    }),
  );
}
