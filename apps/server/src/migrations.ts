import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { applicationId } from "./database.ts";

/**
 * Its body runs inside the transaction that applies every pending migration, and may run SQL and
 * code against the open database. It never opens a file outside the database and never starts a
 * process.
 */
export interface Migration {
  /** Its place in the list, from 1, without gaps. The database's version is the last one applied. */
  number: number;
  /** What it does, for the log. */
  name: string;
  /** A body that returns a promise anyway fails. */
  run(db: DatabaseSync): undefined;
}

export const scheduleCheckMigration = 27;
export const scheduleApprovalMigration = 36;

/** Every migration this server knows, in order. Fixed at build time. */
export const migrations: readonly Migration[] = [
  {
    number: 1,
    name: "mark the database as Whaleshark's",
    run(db) {
      db.exec(`PRAGMA application_id = ${applicationId}`);
    },
  },
  {
    number: 2,
    name: "add the projects table",
    run(db) {
      db.exec(`
        CREATE TABLE projects (
          id TEXT NOT NULL PRIMARY KEY,
          name TEXT NOT NULL,
          path TEXT NOT NULL UNIQUE
        ) STRICT
      `);
    },
  },
  {
    number: 3,
    name: "add the sessions and timeline tables",
    run(db) {
      db.exec(`
        CREATE TABLE sessions (
          id TEXT NOT NULL PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects (id),
          agent TEXT NOT NULL,
          title TEXT NOT NULL,
          state TEXT NOT NULL,
          created INTEGER NOT NULL,
          last_activity INTEGER NOT NULL,
          seq INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX sessions_project ON sessions (project_id);
        CREATE TABLE timeline_items (
          session_id TEXT NOT NULL REFERENCES sessions (id),
          seq INTEGER NOT NULL,
          id TEXT NOT NULL,
          rev INTEGER NOT NULL,
          open INTEGER NOT NULL,
          body TEXT NOT NULL,
          PRIMARY KEY (session_id, seq),
          UNIQUE (session_id, id)
        ) STRICT;
        CREATE INDEX timeline_items_open ON timeline_items (session_id) WHERE open = 1;
      `);
    },
  },
  {
    number: 4,
    name: "index the timeline by rev",
    run(db) {
      db.exec("CREATE INDEX timeline_items_rev ON timeline_items (session_id, rev)");
    },
  },
  {
    number: 5,
    name: "add the agent's reference to sessions",
    run(db) {
      db.exec("ALTER TABLE sessions ADD COLUMN agent_reference TEXT");
    },
  },
  {
    number: 6,
    name: "add project trust, session modes and the settings table",
    run(db) {
      db.exec(`
        ALTER TABLE projects ADD COLUMN trust TEXT NOT NULL DEFAULT 'ask';
        ALTER TABLE sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'full-access';
        CREATE TABLE settings (name TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL) STRICT;
      `);
    },
  },
  {
    number: 7,
    name: "add the follow-up queue",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN queue_version INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE queue_entries (
          session_id TEXT NOT NULL REFERENCES sessions (id),
          id TEXT NOT NULL,
          position INTEGER NOT NULL,
          kind TEXT NOT NULL,
          text TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (session_id, id)
        ) STRICT;
      `);
    },
  },
  {
    number: 8,
    name: "add the model, the thinking level and the context figure to sessions",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN model TEXT;
        ALTER TABLE sessions ADD COLUMN thinking_level TEXT;
        ALTER TABLE sessions ADD COLUMN context_used INTEGER;
        ALTER TABLE sessions ADD COLUMN context_limit INTEGER;
      `);
    },
  },
  {
    number: 9,
    name: "add the worktree settings of projects",
    run(db) {
      db.exec(`
        ALTER TABLE projects ADD COLUMN copy_ignored TEXT NOT NULL DEFAULT '[".env",".env.*"]';
        ALTER TABLE projects ADD COLUMN worktree_by_default INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN default_base TEXT;
      `);
    },
  },
  {
    number: 10,
    name: "add read marks, pins, snoozes, archiving and the user's titles to sessions",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN title_by_user INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE sessions ADD COLUMN unread_by TEXT;
        ALTER TABLE sessions ADD COLUMN unread_seq INTEGER;
        ALTER TABLE sessions ADD COLUMN pinned_at INTEGER;
        ALTER TABLE sessions ADD COLUMN snoozed_until INTEGER;
        ALTER TABLE sessions ADD COLUMN archived_at INTEGER;
        CREATE INDEX sessions_archived ON sessions (archived_at, id) WHERE archived_at IS NOT NULL;
        CREATE INDEX sessions_snoozed ON sessions (snoozed_until) WHERE snoozed_until IS NOT NULL;
      `);
    },
  },
  {
    number: 11,
    name: "add the attachments table",
    run(db) {
      db.exec(`
        CREATE TABLE attachments (
          id TEXT NOT NULL PRIMARY KEY,
          kind TEXT NOT NULL,
          name TEXT NOT NULL,
          size INTEGER NOT NULL,
          media_type TEXT,
          file TEXT NOT NULL,
          state TEXT NOT NULL,
          since INTEGER NOT NULL,
          session_id TEXT,
          entry_id TEXT,
          position INTEGER
        ) STRICT;
        CREATE INDEX attachments_entry ON attachments (session_id, entry_id) WHERE entry_id IS NOT NULL;
        CREATE INDEX attachments_since ON attachments (state, since);
      `);
    },
  },
  {
    number: 12,
    name: "add the worktrees of sessions",
    run(db) {
      db.exec(`
        CREATE TABLE worktrees (
          id TEXT NOT NULL PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects (id),
          session_id TEXT REFERENCES sessions (id),
          repository TEXT NOT NULL,
          folder TEXT NOT NULL,
          session_folder TEXT NOT NULL,
          branch TEXT NOT NULL,
          base TEXT NOT NULL,
          base_commit TEXT NOT NULL,
          state TEXT NOT NULL,
          created INTEGER NOT NULL,
          removed INTEGER
        ) STRICT;
        CREATE INDEX worktrees_state ON worktrees (state);
        CREATE UNIQUE INDEX worktrees_folder ON worktrees (folder) WHERE state <> 'removed';
        CREATE UNIQUE INDEX worktrees_branch ON worktrees (repository, branch) WHERE state <> 'removed';
        ALTER TABLE sessions ADD COLUMN worktree_id TEXT REFERENCES worktrees (id);
      `);
    },
  },
  {
    number: 13,
    name: "store pages with sessions",
    run(db) {
      db.exec(`
        CREATE TABLE pages (
          id TEXT NOT NULL PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          size INTEGER NOT NULL,
          file TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          removed INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX pages_session ON pages (session_id, created_at);
        CREATE INDEX pages_oldest ON pages (updated_at) WHERE removed = 0;
      `);
    },
  },
  {
    number: 14,
    name: "store the machine's MCP servers and switches",
    run(db) {
      db.exec(`
        CREATE TABLE mcp_servers (
          id TEXT NOT NULL PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          enabled INTEGER NOT NULL,
          transport TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE mcp_switches (
          server TEXT NOT NULL REFERENCES mcp_servers (id) ON DELETE CASCADE,
          scope TEXT NOT NULL,
          id TEXT NOT NULL,
          switched_on INTEGER NOT NULL,
          PRIMARY KEY (server, scope, id)
        ) STRICT;
      `);
    },
  },
  {
    number: 15,
    name: "record usage by turn and model",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN usage_so_far TEXT;
        CREATE TABLE usage (
          id INTEGER PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions (id),
          project_id TEXT NOT NULL REFERENCES projects (id),
          agent TEXT NOT NULL,
          turn_seq INTEGER NOT NULL,
          at INTEGER,
          model TEXT,
          input ANY NOT NULL,
          output ANY NOT NULL,
          cache_read ANY NOT NULL,
          cache_write ANY NOT NULL,
          reasoning ANY,
          cost_micros ANY
        ) STRICT;
        CREATE UNIQUE INDEX usage_turn ON usage (session_id, turn_seq, ifnull(model, ''));
        CREATE INDEX usage_at ON usage (at, id);
        CREATE INDEX usage_pending ON usage (session_id) WHERE at IS NULL;
      `);
    },
  },
  {
    number: 16,
    name: "store personal and project dictation word lists",
    run(db) {
      db.exec(`
        CREATE TABLE word_list_terms (
          id TEXT NOT NULL PRIMARY KEY,
          project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
          term TEXT NOT NULL,
          term_key TEXT NOT NULL,
          heard_as TEXT NOT NULL,
          updated INTEGER NOT NULL
        ) STRICT;
        CREATE UNIQUE INDEX word_list_spelling ON word_list_terms (ifnull(project_id, ''), term_key);
        CREATE INDEX word_list_project ON word_list_terms (project_id);
      `);
    },
  },
  {
    number: 17,
    name: "link sessions to pull requests",
    run(db) {
      db.exec(`
        CREATE TABLE session_pull_requests (
          session_id TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
          forge TEXT NOT NULL,
          host TEXT NOT NULL,
          owner TEXT NOT NULL,
          name TEXT NOT NULL,
          number INTEGER NOT NULL,
          url TEXT,
          title TEXT NOT NULL,
          state TEXT NOT NULL,
          head TEXT NOT NULL,
          base TEXT NOT NULL,
          head_commit TEXT NOT NULL,
          checks TEXT NOT NULL,
          linked_by TEXT NOT NULL,
          linked_at INTEGER NOT NULL,
          checked_at INTEGER NOT NULL,
          summary TEXT GENERATED ALWAYS AS (json_object(
            'number', number, 'state', state, 'checks', json_extract(checks, '$.summary'),
            'failed', min(99999, json_extract(checks, '$.counts.failed')),
            'pending', min(99999, json_extract(checks, '$.counts.pending'))
          )) STORED
        ) STRICT;
      `);
    },
  },
  {
    number: 18,
    name: "record which session started a session",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN started_by TEXT REFERENCES sessions (id);
        CREATE INDEX last_agent_message ON timeline_items (session_id, seq DESC)
          WHERE json_extract(body, '$.kind') = 'agent';
      `);
    },
  },
  {
    number: 19,
    name: "continue sessions after a plan limit resets",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN continue_at INTEGER;
        ALTER TABLE sessions ADD COLUMN continue_count INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX sessions_continue ON sessions(continue_at) WHERE continue_at IS NOT NULL;
      `);
    },
  },
  {
    number: 20,
    name: "record the sender, permission ceiling and hops of queued messages",
    run(db) {
      db.exec(`
        ALTER TABLE queue_entries ADD COLUMN sender TEXT REFERENCES sessions (id);
        ALTER TABLE queue_entries ADD COLUMN ceiling TEXT;
        ALTER TABLE queue_entries ADD COLUMN hops INTEGER;
      `);
    },
  },
  {
    number: 21,
    name: "record the end of a worktree's last turn",
    run(db) {
      db.exec("ALTER TABLE worktrees ADD COLUMN last_turn_end INTEGER");
      db.prepare(`
        UPDATE worktrees SET last_turn_end = CASE
          WHEN s.state = 'done' THEN ?
          ELSE (SELECT json_extract(body, '$.time') FROM timeline_items
                WHERE session_id = s.id AND json_extract(body, '$.kind') = 'turn-end'
                ORDER BY seq DESC LIMIT 1)
        END
        FROM sessions s WHERE s.worktree_id = worktrees.id AND s.id = worktrees.session_id
          AND s.state IN ('done', 'stopped', 'error')
      `).run(Date.now());
    },
  },
  {
    number: 22,
    name: "record subagent parents and groups of archived sessions",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN parent_id TEXT REFERENCES sessions (id);
        CREATE INDEX session_children ON sessions (parent_id, created DESC, id DESC);
        ALTER TABLE sessions ADD COLUMN archive_group TEXT;
        ALTER TABLE timeline_items ADD COLUMN child_id TEXT REFERENCES sessions (id);
        CREATE TABLE pending_subagent_reports (
          id TEXT PRIMARY KEY,
          parent_id TEXT NOT NULL REFERENCES sessions (id),
          notice TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    number: 23,
    name: "keep a pending handover and index the first user message",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN pending_handover INTEGER;
        CREATE INDEX first_user_message ON timeline_items (session_id, seq)
          WHERE json_extract(body, '$.kind') = 'user';
      `);
    },
  },
  {
    number: 24,
    name: "keep schedules, their runs and scheduled message origins",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN schedule_id TEXT;
        ALTER TABLE queue_entries ADD COLUMN schedule_id TEXT;
        CREATE TABLE schedules (
          id TEXT PRIMARY KEY,
          definition TEXT NOT NULL,
          creator TEXT,
          enabled INTEGER NOT NULL,
          next_due_at INTEGER,
          updated_at INTEGER NOT NULL,
          disabled_reason TEXT
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX schedules_due ON schedules (next_due_at) WHERE next_due_at IS NOT NULL;
        CREATE TABLE schedule_claims (
          schedule TEXT NOT NULL REFERENCES schedules (id) ON DELETE CASCADE,
          due_at INTEGER NOT NULL,
          PRIMARY KEY (schedule, due_at)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE schedule_runs (
          sequence INTEGER PRIMARY KEY,
          id TEXT UNIQUE NOT NULL,
          schedule TEXT NOT NULL REFERENCES schedules (id) ON DELETE CASCADE,
          due_at INTEGER NOT NULL,
          started_at INTEGER NOT NULL,
          ended_at INTEGER,
          outcome TEXT NOT NULL,
          session TEXT,
          reason TEXT,
          manual INTEGER NOT NULL
        ) STRICT;
        CREATE UNIQUE INDEX timed_runs ON schedule_runs (schedule, due_at) WHERE manual = 0;
        CREATE INDEX schedule_history ON schedule_runs (schedule, sequence DESC);
        CREATE INDEX pending_schedule_runs ON schedule_runs (schedule) WHERE ended_at IS NULL;
      `);
    },
  },
  {
    number: 25,
    name: "save unfinished moves into worktrees",
    run(db) {
      db.exec(`
        CREATE TABLE worktree_move_deliveries (
          run TEXT PRIMARY KEY,
          definition TEXT NOT NULL
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE worktree_moves (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions (id),
          phase TEXT NOT NULL CHECK (phase IN ('saving','saved','applied','done','failed')),
          saved TEXT NOT NULL,
          displacement TEXT,
          applied_files INTEGER NOT NULL DEFAULT 0,
          applied_index INTEGER NOT NULL DEFAULT 0,
          rolled_back INTEGER NOT NULL DEFAULT 0,
          index_cleared INTEGER NOT NULL DEFAULT 0,
          cleared INTEGER NOT NULL DEFAULT 0,
          leftovers TEXT NOT NULL DEFAULT '[]'
        ) STRICT;
        CREATE INDEX project_worktrees ON worktrees (project_id, created DESC, id DESC)
          WHERE session_id IS NOT NULL;
      `);
    },
  },
  {
    number: 26,
    name: "retain terminal jobs and queued job reports",
    run(db) {
      db.exec(`
        ALTER TABLE queue_entries ADD COLUMN job_id TEXT;
        CREATE TABLE terminal_jobs (
          id TEXT PRIMARY KEY,
          session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          created INTEGER NOT NULL,
          state TEXT NOT NULL DEFAULT 'running',
          ended INTEGER,
          code INTEGER,
          signal TEXT,
          output TEXT,
          had_secret INTEGER NOT NULL DEFAULT 0,
          removed INTEGER NOT NULL DEFAULT 0,
          closed INTEGER NOT NULL DEFAULT 0,
          suppressed INTEGER NOT NULL DEFAULT 0,
          told INTEGER NOT NULL DEFAULT 0
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX session_jobs ON terminal_jobs(session, closed, ended, id);
      `);
    },
  },
  {
    number: scheduleCheckMigration,
    name: "store schedule check scripts, approval and results",
    run(db) {
      db.exec(`
        ALTER TABLE schedules ADD COLUMN script TEXT;
        ALTER TABLE schedules ADD COLUMN script_approved INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE schedule_runs ADD COLUMN check_result TEXT;
      `);
    },
  },
  {
    number: 28,
    name: "watch linked pull requests",
    run(db) {
      db.exec(`
      ALTER TABLE queue_entries ADD COLUMN watch_number TEXT;
      CREATE TABLE pull_request_watches (
        session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        data TEXT NOT NULL,
        summary TEXT NOT NULL
      ) STRICT, WITHOUT ROWID;
      CREATE TRIGGER remove_pull_watch AFTER DELETE ON session_pull_requests
        WHEN NOT EXISTS (SELECT 1 FROM session_pull_requests WHERE session_id=OLD.session_id)
        BEGIN DELETE FROM pull_request_watches WHERE session=OLD.session_id; END;
    `);
    },
  },
  {
    number: 29,
    name: "keep the favorite models",
    run(db) {
      db.exec(`
        CREATE TABLE favorite_models (
          position INTEGER PRIMARY KEY AUTOINCREMENT,
          agent TEXT NOT NULL,
          model TEXT NOT NULL,
          name TEXT NOT NULL,
          provider TEXT,
          UNIQUE (agent, model)
        ) STRICT;
      `);
    },
  },
  {
    number: 30,
    name: "keep each session's plan",
    run(db) {
      db.exec(`ALTER TABLE sessions ADD COLUMN plan TEXT;`);
    },
  },
  {
    number: 31,
    name: "keep the forge item a session was started from",
    run(db) {
      db.exec(`
        CREATE TABLE session_forge_items (
          session_id TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          number INTEGER NOT NULL,
          created INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX session_forge_items_item ON session_forge_items (kind, number);
      `);
    },
  },
  {
    number: 32,
    name: "keep when each pull request was last seen",
    run(db) {
      db.exec(`
        CREATE TABLE forge_seen (
          forge TEXT NOT NULL,
          host TEXT NOT NULL COLLATE NOCASE,
          owner TEXT NOT NULL COLLATE NOCASE,
          name TEXT NOT NULL COLLATE NOCASE,
          number INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (forge, host, owner, name, number)
        ) STRICT;
      `);
    },
  },
  {
    number: 33,
    name: "add the environment variables of projects",
    run(db) {
      db.exec(`ALTER TABLE projects ADD COLUMN env TEXT NOT NULL DEFAULT '[]';`);
    },
  },
  {
    number: 34,
    name: "keep removed projects and the usage of removed sessions",
    run(db) {
      db.exec(`
        CREATE TABLE projects_kept (
          id TEXT NOT NULL PRIMARY KEY,
          name TEXT NOT NULL,
          path TEXT NOT NULL,
          trust TEXT NOT NULL DEFAULT 'ask',
          copy_ignored TEXT NOT NULL DEFAULT '[".env",".env.*"]',
          worktree_by_default INTEGER NOT NULL DEFAULT 0,
          default_base TEXT,
          env TEXT NOT NULL DEFAULT '[]',
          removed_at INTEGER
        ) STRICT;
        INSERT INTO projects_kept (id, name, path, trust, copy_ignored, worktree_by_default,
          default_base, env)
          SELECT id, name, path, trust, copy_ignored, worktree_by_default, default_base, env
          FROM projects ORDER BY rowid;
        DROP TABLE projects;
        ALTER TABLE projects_kept RENAME TO projects;
        CREATE UNIQUE INDEX projects_path ON projects (path) WHERE removed_at IS NULL;
        CREATE TABLE usage_kept (
          id INTEGER PRIMARY KEY,
          session_id TEXT NOT NULL,
          project_id TEXT NOT NULL REFERENCES projects (id),
          agent TEXT NOT NULL,
          turn_seq INTEGER NOT NULL,
          at INTEGER,
          model TEXT,
          input ANY NOT NULL,
          output ANY NOT NULL,
          cache_read ANY NOT NULL,
          cache_write ANY NOT NULL,
          reasoning ANY,
          cost_micros ANY
        ) STRICT;
        INSERT INTO usage_kept SELECT id, session_id, project_id, agent, turn_seq, at, model, input,
          output, cache_read, cache_write, reasoning, cost_micros FROM usage;
        DROP TABLE usage;
        ALTER TABLE usage_kept RENAME TO usage;
        CREATE UNIQUE INDEX usage_turn ON usage (session_id, turn_seq, ifnull(model, ''));
        CREATE INDEX usage_at ON usage (at, id);
        CREATE INDEX usage_pending ON usage (session_id) WHERE at IS NULL;
        CREATE TABLE removed_sessions (
          id TEXT NOT NULL PRIMARY KEY,
          agent TEXT NOT NULL,
          agent_reference TEXT,
          title TEXT NOT NULL
        ) STRICT, WITHOUT ROWID;
      `);
    },
  },
  {
    number: 35,
    name: "keep several pull requests and issues for each session",
    run(db) {
      const item = `
        session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
        forge TEXT NOT NULL,
        host TEXT NOT NULL COLLATE NOCASE,
        owner TEXT NOT NULL COLLATE NOCASE,
        name TEXT NOT NULL COLLATE NOCASE,
        number INTEGER NOT NULL`;
      const pull =
        "session_id, forge, host, owner, name, number, url, title, state, head, base, head_commit, checks, linked_by, linked_at, checked_at";
      db.exec(`
        CREATE TABLE session_pull_links (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ${item},
          url TEXT,
          title TEXT NOT NULL,
          state TEXT NOT NULL,
          head TEXT NOT NULL,
          base TEXT NOT NULL,
          head_commit TEXT NOT NULL,
          checks TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT '{}',
          linked_by TEXT NOT NULL,
          linked_at INTEGER NOT NULL,
          checked_at INTEGER NOT NULL,
          summary TEXT GENERATED ALWAYS AS (json_object(
            'number', number, 'state', state, 'checks', json_extract(checks, '$.summary'),
            'failed', min(99999, json_extract(checks, '$.counts.failed')),
            'pending', min(99999, json_extract(checks, '$.counts.pending'))
          )) STORED,
          UNIQUE (session_id, forge, host, owner, name, number)
        ) STRICT;
        INSERT INTO session_pull_links (${pull})
          SELECT ${pull} FROM session_pull_requests ORDER BY linked_at, session_id;
        CREATE TABLE link_watches AS
          SELECT p.id AS link, w.data, w.summary
          FROM pull_request_watches w JOIN session_pull_links p ON p.session_id = w.session;
        DROP TABLE pull_request_watches;
        DROP TABLE session_pull_requests;
        ALTER TABLE session_pull_links RENAME TO session_pull_requests;
        CREATE TABLE pull_request_watches (
          link INTEGER PRIMARY KEY REFERENCES session_pull_requests (id) ON DELETE CASCADE,
          data TEXT NOT NULL,
          summary TEXT NOT NULL
        ) STRICT;
        INSERT INTO pull_request_watches SELECT link, data, summary FROM link_watches;
        DROP TABLE link_watches;
        CREATE INDEX session_pull_requests_item ON session_pull_requests (number);
        CREATE TABLE session_issues (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ${item},
          url TEXT,
          title TEXT NOT NULL,
          state TEXT NOT NULL,
          linked_by TEXT NOT NULL,
          linked_at INTEGER NOT NULL,
          checked_at INTEGER NOT NULL,
          UNIQUE (session_id, forge, host, owner, name, number)
        ) STRICT;
        CREATE TABLE session_unlinked (
          ${item},
          kind TEXT NOT NULL,
          PRIMARY KEY (session_id, kind, forge, host, owner, name, number)
        ) STRICT, WITHOUT ROWID;
        ALTER TABLE session_forge_items ADD COLUMN linked INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE sessions ADD COLUMN checkout TEXT;
      `);
    },
  },
  {
    number: scheduleApprovalMigration,
    name: "turn off automations whose script waits for approval",
    run(db) {
      db.prepare(`UPDATE schedules SET enabled=0,next_due_at=NULL,updated_at=?,
        disabled_reason=coalesce(disabled_reason,
          'its script was still waiting for you to allow it. Read the script, then turn this on')
        WHERE script IS NOT NULL AND script_approved=0`).run(Date.now());
      db.exec("ALTER TABLE schedules DROP COLUMN script_approved");
    },
  },
  {
    number: 37,
    name: "give the server its id",
    run(db) {
      db.exec("CREATE TABLE server (id TEXT NOT NULL PRIMARY KEY) STRICT, WITHOUT ROWID");
      db.prepare("INSERT INTO server (id) VALUES (?)").run(randomUUID());
    },
  },
  {
    number: 38,
    name: "keep the earlier agents of each session",
    run(db) {
      db.exec("ALTER TABLE sessions ADD COLUMN earlier_agents TEXT");
      db.exec(`
        UPDATE sessions SET earlier_agents = kept.agents FROM (
          SELECT session_id, json_group_array(json_object('id', id, 'name', name) ORDER BY seq DESC)
            AS agents
          FROM (
            SELECT *, row_number() OVER (PARTITION BY session_id ORDER BY seq DESC) AS place
            FROM (
              SELECT t.session_id, max(t.seq) AS seq, json_extract(t.body, '$.from.id') AS id,
                json_extract(t.body, '$.from.name') AS name
              FROM timeline_items t JOIN sessions s ON s.id = t.session_id
              WHERE json_extract(t.body, '$.kind') = 'agent-switch'
                AND json_extract(t.body, '$.from.id') <> s.agent
              GROUP BY t.session_id, json_extract(t.body, '$.from.id')
            )
          ) WHERE place <= 3 GROUP BY session_id
        ) AS kept WHERE kept.session_id = sessions.id`);
    },
  },
  {
    number: 39,
    name: "keep the earlier versions of each page",
    run(db) {
      db.exec(`
        ALTER TABLE pages ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE pages ADD COLUMN restored_from INTEGER;
        ALTER TABLE pages ADD COLUMN restored_as INTEGER;
        CREATE TABLE page_versions (
          page_id TEXT NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
          version INTEGER NOT NULL,
          title TEXT NOT NULL,
          size INTEGER NOT NULL,
          file TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (page_id, version)
        ) STRICT, WITHOUT ROWID;`);
    },
  },
  {
    number: 40,
    name: "keep the settings that follow a person",
    run(db) {
      db.exec(`
        CREATE TABLE saved_settings (
          name TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          at INTEGER NOT NULL,
          count INTEGER NOT NULL,
          "by" TEXT NOT NULL
        ) STRICT, WITHOUT ROWID;`);
    },
  },
  {
    number: 41,
    name: "keep favorite models and personal words with the settings that follow a person",
    run(db) {
      db.function("sha256", (text) => createHash("sha256").update(String(text)).digest("hex"));
      db.exec(`
        DELETE FROM saved_settings WHERE name LIKE 'server.%';
        INSERT INTO saved_settings
          SELECT 'server.favorites/' || agent || '/' || model,
            json_object('name', name, 'provider', provider, 'starred', position),
            0, 0, 'server-' || (SELECT id FROM server)
          FROM favorite_models;
        INSERT INTO saved_settings
          SELECT 'server.words/' || substr(sha256(term_key), 1, 32),
            json_object('id', id, 'term', term, 'heardAs', json(heard_as), 'updated', updated),
            0, 0, 'server-' || (SELECT id FROM server)
          FROM word_list_terms WHERE project_id IS NULL;
        DROP TABLE favorite_models;
        DELETE FROM word_list_terms WHERE project_id IS NULL;
        CREATE TABLE settings_only_here (name TEXT NOT NULL PRIMARY KEY) STRICT, WITHOUT ROWID;
        CREATE TABLE settings_to_share (name TEXT NOT NULL PRIMARY KEY) STRICT, WITHOUT ROWID;
        INSERT INTO settings_to_share SELECT name FROM settings;`);
    },
  },
  {
    number: 42,
    name: "keep the notices for a hub and the ones a hub collects",
    run(db) {
      db.exec(`
        CREATE TABLE hub_link (
          only INTEGER PRIMARY KEY CHECK (only = 1),
          hub TEXT NOT NULL,
          key TEXT,
          way TEXT
        ) STRICT;
        CREATE TABLE hub_outbox (
          subject TEXT PRIMARY KEY,
          id TEXT NOT NULL,
          notice TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('new', 'tried', 'taken', 'ended')),
          at INTEGER NOT NULL
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE hub_members (
          computer TEXT PRIMARY KEY,
          line TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          key TEXT NOT NULL,
          added_at INTEGER NOT NULL,
          last_at INTEGER
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE hub_removed (
          computer TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          at INTEGER NOT NULL
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE hub_notices (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          computer TEXT NOT NULL,
          subject TEXT NOT NULL,
          id TEXT NOT NULL,
          ended INTEGER NOT NULL,
          notice TEXT NOT NULL,
          at INTEGER NOT NULL,
          UNIQUE (computer, subject)
        ) STRICT;`);
    },
  },
  {
    number: 43,
    name: "let other computers use the MCP servers of the hub",
    run(db) {
      db.exec(`
        CREATE TABLE hub_mcp (
          server TEXT PRIMARY KEY REFERENCES mcp_servers (id) ON DELETE CASCADE,
          active INTEGER NOT NULL,
          computers TEXT
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE hub_mcp_uses (
          server TEXT NOT NULL REFERENCES hub_mcp (server) ON DELETE CASCADE,
          computer TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (server, computer)
        ) STRICT, WITHOUT ROWID;`);
    },
  },
  {
    number: 44,
    name: "use the MCP servers of the hub on this computer",
    run(db) {
      db.exec(`
        CREATE TABLE hub_mcp_known (
          hub TEXT NOT NULL,
          server TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          status TEXT NOT NULL
        ) STRICT;
        CREATE TABLE hub_mcp_out (
          hub TEXT NOT NULL,
          server TEXT NOT NULL,
          scope TEXT NOT NULL,
          id TEXT NOT NULL,
          PRIMARY KEY (server, scope, id)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE hub_mcp_moved (
          server TEXT PRIMARY KEY REFERENCES mcp_servers (id) ON DELETE CASCADE,
          hub TEXT NOT NULL,
          target TEXT NOT NULL,
          done INTEGER NOT NULL
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE hub_mcp_own_names (name TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;`);
    },
  },
  {
    number: 45,
    name: "reach computers through the hub",
    run(db) {
      db.exec(`
        CREATE TABLE hub_reach (
          only INTEGER PRIMARY KEY CHECK (only = 1),
          hub TEXT NOT NULL
        ) STRICT;`);
    },
  },
  {
    number: 46,
    name: "keep the links of guests",
    run(db) {
      db.exec(`
        CREATE TABLE guests (
          only INTEGER PRIMARY KEY CHECK (only = 1),
          active INTEGER NOT NULL,
          port INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE guest_links (
          id TEXT PRIMARY KEY,
          session TEXT NOT NULL,
          name TEXT NOT NULL,
          scope TEXT NOT NULL,
          after INTEGER NOT NULL,
          lasts TEXT NOT NULL,
          suggest INTEGER NOT NULL,
          made INTEGER NOT NULL,
          until INTEGER NOT NULL,
          secret TEXT NOT NULL,
          cookie TEXT,
          opened INTEGER,
          seen INTEGER
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE guest_suggestions (
          id TEXT PRIMARY KEY,
          link TEXT NOT NULL REFERENCES guest_links (id) ON DELETE CASCADE,
          at INTEGER NOT NULL,
          text TEXT
        ) STRICT, WITHOUT ROWID;`);
    },
  },
  {
    number: 47,
    name: "lend sessions to the guests of the hub",
    run(db) {
      db.exec(`
        ALTER TABLE guest_links ADD COLUMN computer TEXT;
        ALTER TABLE guest_links ADD COLUMN loan TEXT;
        ALTER TABLE guest_links ADD COLUMN away INTEGER;
        ALTER TABLE guest_links ADD COLUMN told INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE guest_loans (
          id TEXT PRIMARY KEY,
          hub TEXT NOT NULL,
          session TEXT NOT NULL,
          name TEXT NOT NULL,
          scope TEXT NOT NULL,
          after INTEGER NOT NULL,
          lasts TEXT NOT NULL,
          made INTEGER NOT NULL,
          until INTEGER NOT NULL,
          used INTEGER NOT NULL,
          over INTEGER NOT NULL
        ) STRICT, WITHOUT ROWID;`);
    },
  },
  {
    number: 48,
    name: "bind the links of guests to their address",
    run(db) {
      db.exec(`
        DELETE FROM guest_suggestions
          WHERE link IN (SELECT id FROM guest_links WHERE cookie IS NOT NULL);
        DELETE FROM guest_links WHERE cookie IS NOT NULL;
        ALTER TABLE guest_links RENAME COLUMN cookie TO key;
        ALTER TABLE guest_links ADD COLUMN origin TEXT NOT NULL DEFAULT '';
        UPDATE guest_links SET origin = 'http://127.0.0.1:' || (SELECT port FROM guests);`);
    },
  },
  {
    number: 49,
    name: "keep a side chat beside a session",
    run(db) {
      db.exec(`
        CREATE TABLE side_chats (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
          agent TEXT NOT NULL,
          agent_reference TEXT,
          seq INTEGER NOT NULL DEFAULT 0,
          asked INTEGER NOT NULL DEFAULT 0,
          working INTEGER NOT NULL DEFAULT 0,
          usage_so_far TEXT,
          created INTEGER NOT NULL,
          deleted_at INTEGER
        ) STRICT, WITHOUT ROWID;
        CREATE UNIQUE INDEX side_chat_of_session ON side_chats (session_id) WHERE deleted_at IS NULL;
        CREATE INDEX side_chats_of_session ON side_chats (session_id);
        CREATE TABLE side_chat_items (
          chat_id TEXT NOT NULL REFERENCES side_chats (id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          id TEXT NOT NULL,
          rev INTEGER NOT NULL,
          open INTEGER NOT NULL,
          body TEXT NOT NULL,
          PRIMARY KEY (chat_id, seq)
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX side_chat_items_changed ON side_chat_items (chat_id, rev);
        CREATE TABLE side_chat_copies (
          agent TEXT NOT NULL,
          agent_reference TEXT NOT NULL,
          PRIMARY KEY (agent, agent_reference)
        ) STRICT, WITHOUT ROWID;`);
    },
  },
  {
    number: 50,
    name: "keep how a project's sessions start and its icon",
    run(db) {
      db.exec(`
        ALTER TABLE projects ADD COLUMN start_agent TEXT;
        ALTER TABLE projects ADD COLUMN start_mode TEXT;
        ALTER TABLE projects ADD COLUMN icon TEXT;`);
    },
  },
  {
    number: 51,
    name: "keep the points that a session can go back to",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN copy_of TEXT;
        ALTER TABLE sessions ADD COLUMN cut_at INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE sessions ADD COLUMN went_back TEXT;
        ALTER TABLE sessions ADD COLUMN copied_from TEXT;
        CREATE TABLE turn_points (
          session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
          turn INTEGER NOT NULL,
          at INTEGER NOT NULL,
          agent_reference TEXT,
          point TEXT,
          untaken INTEGER NOT NULL DEFAULT 0,
          shared INTEGER NOT NULL DEFAULT 0,
          folder TEXT,
          files_before TEXT,
          files_after TEXT,
          left_at INTEGER,
          PRIMARY KEY (session_id, turn)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE left_items (
          session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          id TEXT NOT NULL,
          rev INTEGER NOT NULL,
          open INTEGER NOT NULL,
          body TEXT NOT NULL,
          child_id TEXT,
          PRIMARY KEY (session_id, seq)
        ) STRICT, WITHOUT ROWID;`);
    },
  },
  {
    number: 52,
    name: "let guests in from outside",
    run(db) {
      db.exec(`
        CREATE TABLE guest_outside (
          only INTEGER PRIMARY KEY CHECK (only = 1),
          audience TEXT NOT NULL,
          name TEXT,
          port INTEGER NOT NULL,
          leaving INTEGER NOT NULL
        ) STRICT;`);
    },
  },
  {
    number: 53,
    name: "keep what runs in the background for the next start",
    run(db) {
      db.exec(`
        CREATE TABLE background_work (
          session_id TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
          works TEXT NOT NULL,
          went_on INTEGER NOT NULL
        ) STRICT;`);
    },
  },
  {
    number: 54,
    name: "keep the turn that a restart cut off",
    run(db) {
      db.exec("ALTER TABLE background_work ADD COLUMN turn TEXT;");
    },
  },
  {
    number: 55,
    name: "keep which sessions of automations stand among the person's own",
    run(db) {
      db.exec("ALTER TABLE sessions ADD COLUMN kept INTEGER NOT NULL DEFAULT 0;");
    },
  },
  {
    number: 56,
    name: "keep the sessions that work for another computer or on one",
    run(db) {
      db.exec(`
        ALTER TABLE sessions ADD COLUMN started_away TEXT;
        ALTER TABLE sessions ADD COLUMN started_away_depth INTEGER;
        ALTER TABLE sessions ADD COLUMN guided_away INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE queue_entries ADD COLUMN sender_away TEXT;
        CREATE INDEX sessions_started_away ON sessions (started_away) WHERE started_away IS NOT NULL;
        CREATE TABLE away_sessions (
          id TEXT PRIMARY KEY,
          starter TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
          computer TEXT NOT NULL,
          session TEXT NOT NULL,
          is_child INTEGER NOT NULL,
          created INTEGER NOT NULL,
          is_working INTEGER NOT NULL,
          news TEXT NOT NULL,
          run TEXT
        ) STRICT;
        CREATE INDEX away_sessions_starter ON away_sessions (starter, created DESC);`);
    },
  },
  {
    number: 57,
    name: "store missions",
    run(db) {
      db.exec(`
        CREATE TABLE missions (
          id TEXT PRIMARY KEY,
          definition TEXT NOT NULL,
          state TEXT NOT NULL,
          reached TEXT,
          seen_at INTEGER NOT NULL,
          told_at INTEGER NOT NULL,
          created INTEGER NOT NULL,
          updated INTEGER NOT NULL,
          archived_at INTEGER
        ) STRICT;
        CREATE TABLE mission_parts (
          mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          position INTEGER NOT NULL,
          title TEXT NOT NULL,
          detail TEXT NOT NULL,
          state TEXT NOT NULL,
          note TEXT NOT NULL,
          updated INTEGER NOT NULL,
          PRIMARY KEY (mission, id)
        ) STRICT;
        CREATE TABLE mission_sessions (
          session TEXT PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
          mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
          part TEXT,
          state TEXT NOT NULL,
          put_away INTEGER NOT NULL DEFAULT 0
        ) STRICT;
        CREATE INDEX mission_sessions_mission ON mission_sessions (mission);
        CREATE TABLE mission_decisions (
          mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          what TEXT NOT NULL,
          instead TEXT NOT NULL,
          undo TEXT NOT NULL,
          differs INTEGER NOT NULL,
          part TEXT,
          at INTEGER NOT NULL,
          PRIMARY KEY (mission, id)
        ) STRICT;
        CREATE TABLE mission_asks (
          mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          kind TEXT NOT NULL,
          text TEXT NOT NULL,
          choices TEXT NOT NULL,
          blocks INTEGER NOT NULL,
          part TEXT,
          session TEXT REFERENCES sessions (id) ON DELETE SET NULL,
          item TEXT,
          at INTEGER NOT NULL,
          PRIMARY KEY (mission, id)
        ) STRICT;
        CREATE TABLE mission_files (
          mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          text TEXT NOT NULL,
          updated INTEGER NOT NULL,
          PRIMARY KEY (mission, name)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE mission_news (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          session TEXT,
          text TEXT NOT NULL,
          at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX mission_news_mission ON mission_news (mission, id);`);
    },
  },
];

/**
 * The version a list brings a database to: the number of its last migration. It throws when the
 * list is empty or its numbers do not run from 1 without gaps, which is a mistake in the code.
 */
export function latestVersion(list: readonly Migration[]): number {
  if (list.length === 0) throw new Error("The list of migrations is empty");
  list.forEach((migration, index) => {
    if (migration.number !== index + 1) {
      throw new Error(
        `Migration ${migration.number} is at place ${index + 1} in the list: numbers must run from 1 without gaps`,
      );
    }
  });
  return list.length;
}
