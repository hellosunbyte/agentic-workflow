import { expect, it } from 'vitest';
import type { AppEvent } from '@control-room/shared';
import { testContext } from './helpers';

it('publishes state-only writes immediately without adding activity log entries', () => {
  const { store, bus } = testContext();
  const p = store.createProject({ name: 'P', brief: 'B', repo: 'me/repo' });
  const a = store.createAgent({ projectId: p.id, name: 'A', role: 'developer' });
  const t = store.createTask({ projectId: p.id, title: 'T' });
  const before = store.listEvents(p.id).length;
  const events: AppEvent[] = [];
  const unsubscribe = bus.subscribe((event) => events.push(event));
  store.updateProject(p.id, { running: true });
  store.updateTask(t.id, { status: 'qa' });
  store.updateAgent(a.id, { status: 'idle', activity: '' });
  expect(events.map((e) => [e.projectId, e.agentId, e.taskId])).toEqual([
    [p.id, null, null],
    [p.id, null, t.id],
    [p.id, a.id, null],
  ]);
  expect(events.every((e) => e.type === 'state.changed')).toBe(true);
  expect(store.listEvents(p.id)).toHaveLength(before);
  unsubscribe();
});
