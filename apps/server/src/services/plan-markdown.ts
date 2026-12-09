import type { Milestone, Project, Task } from '@control-room/shared';

const inline = (text: string) => text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]<>#|]/g, '\\$&');

/** Render the current stored plan, so exports include manual task edits and revisions. */
export function planMarkdown(project: Project, milestones: Milestone[], tasks: Task[]): string {
  const lines = [
    `# ${inline(project.name)} — Plan`,
    '',
    `**Repository:** ${inline(project.repo)}`,
    `**Base branch:** ${inline(project.baseBranch)}`,
    '',
    '## Project brief',
    '',
    project.brief,
    '',
  ];
  const groups = milestones.map((m) => ({
    title: m.title,
    tasks: tasks.filter((t) => t.milestoneId === m.id),
  }));
  const ungrouped = tasks.filter((t) => !milestones.some((m) => m.id === t.milestoneId));
  if (ungrouped.length) groups.push({ title: 'Other tasks', tasks: ungrouped });
  const refs = new Map(groups.flatMap((group) => group.tasks).map((task, i) => [task.id, `T${i + 1}`]));
  for (const group of groups.filter((g) => g.tasks.length)) {
    lines.push(`## ${inline(group.title)}`, '');
    for (const task of group.tasks) {
      lines.push(`### ${refs.get(task.id)}. ${inline(task.title)}`, '', `**Status:** ${task.status}`, '');
      if (task.body) lines.push(task.body, '');
      if (task.acceptanceCriteria.length) {
        lines.push('**Acceptance criteria**', '');
        for (const criterion of task.acceptanceCriteria) {
          lines.push(`- [ ] ${criterion.replace(/\r?\n/g, '\n  ')}`);
        }
        lines.push('');
      }
      if (task.dependsOn.length) {
        const deps = task.dependsOn.map((id) => {
          const dependency = tasks.find((t) => t.id === id);
          return dependency ? `${refs.get(id)}: ${inline(dependency.title)}` : inline(id);
        });
        lines.push(`**Depends on:** ${deps.join('; ')}`, '');
      }
    }
  }
  return lines.join('\n');
}

export function planFilename(project: Project): string {
  const name = project.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return `${name || 'project'}-plan.md`;
}
