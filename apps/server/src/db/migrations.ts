/** Append-only list of migrations; index + 1 is stored in PRAGMA user_version. */
export const migrations: string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    brief TEXT NOT NULL DEFAULT '',
    repo TEXT NOT NULL DEFAULT '',
    base_branch TEXT NOT NULL DEFAULT 'main',
    status TEXT NOT NULL DEFAULT 'draft',
    running INTEGER NOT NULL DEFAULT 0,
    settings TEXT NOT NULL,
    brief_updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'idle',
    focus TEXT NOT NULL DEFAULT '',
    current_task_id TEXT,
    activity TEXT NOT NULL DEFAULT '',
    status_since TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX agents_project ON agents(project_id);

  CREATE TABLE milestones (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    position INTEGER NOT NULL
  );
  CREATE INDEX milestones_project ON milestones(project_id);

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
    issue_number INTEGER,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    acceptance_criteria TEXT NOT NULL DEFAULT '[]',
    depends_on TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'draft',
    resume_status TEXT,
    assignee_id TEXT,
    branch TEXT,
    pr_number INTEGER,
    pr_url TEXT,
    review_rounds INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '[]',
    timeline TEXT NOT NULL DEFAULT '[]',
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX tasks_project ON tasks(project_id, status);

  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task_id TEXT,
    agent_id TEXT,
    kind TEXT NOT NULL,
    from_label TEXT NOT NULL,
    ref TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    context TEXT NOT NULL DEFAULT '',
    options TEXT NOT NULL,
    recommended INTEGER,
    status TEXT NOT NULL DEFAULT 'open',
    answer TEXT,
    created_at TEXT NOT NULL,
    answered_at TEXT
  );
  CREATE INDEX decisions_project ON decisions(project_id, status);

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    task_id TEXT,
    role TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    cost_usd REAL NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX runs_project ON runs(project_id, started_at);

  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT,
    agent_id TEXT,
    task_id TEXT,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX events_project ON events(project_id, id);

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE plan_messages (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX plan_messages_project ON plan_messages(project_id, sequence);
  `,
  `
  ALTER TABLE plan_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message';
  CREATE UNIQUE INDEX plan_messages_brief ON plan_messages(project_id) WHERE kind = 'brief';
  INSERT INTO plan_messages (id, project_id, role, content, created_at, kind)
    SELECT 'brief_' || id, id, 'user', brief, created_at, 'brief' FROM projects;
  `,
  `ALTER TABLE tasks ADD COLUMN qa_failures INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE tasks ADD COLUMN approved_review TEXT;
   ALTER TABLE tasks ADD COLUMN awaiting_ci_since TEXT;`,
  `ALTER TABLE tasks ADD COLUMN conflict_rounds INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE tasks ADD COLUMN qa_head TEXT;`,
  `
  CREATE TABLE connections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key_enc TEXT NOT NULL DEFAULT '',
    key_hint TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE staff (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    engine TEXT NOT NULL,
    connection_id TEXT REFERENCES connections(id) ON DELETE RESTRICT,
    model TEXT NOT NULL DEFAULT '',
    effort TEXT,
    instructions TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  ALTER TABLE agents ADD COLUMN staff_id TEXT REFERENCES staff(id) ON DELETE CASCADE;
  CREATE UNIQUE INDEX agents_staff ON agents(project_id, staff_id) WHERE staff_id IS NOT NULL;
  `,
  `
  ALTER TABLE runs DROP COLUMN cost_usd;
  UPDATE projects SET settings = json_remove(settings, '$.weeklyBudgetUsd');
  `,
  `
  CREATE TABLE github_apps (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    url TEXT NOT NULL,
    owner TEXT NOT NULL DEFAULT '',
    private_key_enc TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  ALTER TABLE staff ADD COLUMN github_app_id TEXT REFERENCES github_apps(id) ON DELETE RESTRICT;

  -- Settings for agents of the auto-created team, which are the same people in every project.
  CREATE TABLE default_agents (
    role TEXT NOT NULL,
    name TEXT NOT NULL,
    github_app_id TEXT NOT NULL REFERENCES github_apps(id) ON DELETE RESTRICT,
    PRIMARY KEY (role, name)
  );
  `,
  `
  -- Apps being created on GitHub, so its redirect still works after a restart.
  CREATE TABLE github_app_flows (
    state TEXT PRIMARY KEY,
    assign_to TEXT,
    expires_at INTEGER NOT NULL
  );
  `,
];
