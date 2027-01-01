import {
  inheritPreviousFolders,
  rememberPreviousFolder,
  saveProjectIdentity,
} from "./project-records.ts";
import { bestEffort } from "./best-effort.ts";
import { repositoryFile, readRepository, sameDefinition } from "./repository-defaults.ts";
import { watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  agentOverridesSchema,
  agentVariablesSchema,
  savedCommandsSchema,
  runnableCommands,
  type RepositoryDefaults,
  type CommandChoice,
  type SavedCommand,
  type AgentVariable,
  copyIgnoredSchema,
  type GitAutoPullStatus,
  type ProjectGitText,
  projectGitTextSchema,
  titleInstructionsSchema,
  defaultCopyIgnored,
  errorCode,
  folderMarkSchema,
  type FolderMark,
  letterIcon,
  maxAgentVariables,
  maxPathLength,
  maxProjectNameLength,
  type NewSessionAgent,
  newSessionAgentUpdateSchema,
  type PermissionMode,
  permissionModeSchema,
  type Project,
  projectIconSchema,
  projectTrustSchema,
  type ProjectTrust,
  type ParsedParams,
  type ProjectWorktreeSettings,
  worktreeBaseSchema,
} from "@whaleshark/protocol";
import { withChangedEntries } from "./changed-entries.ts";
import type { Directory } from "./directory.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";

export const maxProjects = 1000;

/** The name a project gets when nothing is left of its folder's name. */
export const fallbackProjectName = "Folder";

/**
 * A new project's name, from its folder's real path: the last part, with control characters
 * replaced by spaces, trimmed, and cut to 100 characters, counted as code points. A name cut in
 * the middle is trimmed again. The root folder's name is `/`, and a name with nothing left is
 * `Project`.
 */
export function projectName(realPath: string): string {
  if (realPath === "/") return "/";
  const last = realPath.slice(realPath.lastIndexOf("/") + 1);
  const trimmed = last.replace(/\p{Cc}/gu, " ").trim();
  const characters = Array.from(trimmed);
  const name =
    characters.length <= maxProjectNameLength
      ? trimmed
      : characters.slice(0, maxProjectNameLength).join("").trimEnd();
  return name === "" ? fallbackProjectName : name;
}

export interface ProjectsOptions {
  db: DatabaseSync;
  directory: Directory;
  log: (line: string) => void;
  /** The most projects this server holds. */
  limit: number;
  privateRoot?: string;
  defaultTrust: () => ProjectTrust;
}

/** How a project is one with those on the person's other computers. */
export interface SharedAs {
  /** Absent for a second clone of the same repository here. */
  key?: string;
  address?: string;
  apart?: true;
}

/** What a person chose for one project. Each is absent while it follows this server. */
export interface ProjectChoices {
  agentOverrides?: Record<string, boolean>;
  commands?: SavedCommand[];
  startAgent?: NewSessionAgent;
  startMode?: PermissionMode;
  icon?: string;
  folderMark?: FolderMark;
  agentBrowserAccess?: boolean;
  gitText?: ProjectGitText;
  gitAutoPull?: boolean;
  titleInstructions?: string;
}

export type StoredProject = Pick<Project, "id" | "name" | "path"> & {
  trust: ProjectTrust;
  env: AgentVariable[];
  withoutFolder?: true;
  archived?: true;
  choices?: ProjectChoices;
  repositoryDefaults?: RepositoryDefaults;
  shared?: SharedAs | undefined;
};

type Binding = ParsedParams<"sessions.continueWithoutFolder"> & {
  worktree?: { id: string; sessionFolder: string } | null;
};

/**
 * Every change is one transaction, and the directory changes only after it committed. Everything
 * here is synchronous, so two requests never interleave inside a change.
 */
export class Projects {
  #options: ProjectsOptions;
  #byId = new Map<string, StoredProject>();
  #byPath = new Map<string, StoredProject>();
  #pullResults = new Map<string, GitAutoPullStatus>();
  onPullChange?: () => void;
  #listChanged: (() => void) | undefined;

  #watching = false;
  #listeners = new Map<string, () => void>();

  constructor(options: ProjectsOptions) {
    options.db.exec(`CREATE TABLE IF NOT EXISTS repository_reviews (
      project TEXT NOT NULL, name TEXT NOT NULL, definition TEXT NOT NULL, allowed INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS repository_reviews_by_name ON repository_reviews(project,name)`);
    this.#options = options;
  }

  watchRepositories() {
    this.#watching = true;
    for (const project of this.#byId.values()) this.#watch(project);
  }

  stop() {
    this.#watching = false;
    for (const stop of this.#listeners.values()) stop();
    this.#listeners.clear();
  }

  #watch(project: StoredProject) {
    const { id, path } = project;
    this.#listeners.get(id)?.();
    if (!this.#watching || project.withoutFolder) return;
    const file = join(path, repositoryFile);
    const changed = () => this.refreshRepository(id);
    watchFile(file, { persistent: false, interval: 750 }, changed);
    this.#listeners.set(id, () => unwatchFile(file, changed));
  }

  refreshRepository(id: string) {
    const current = this.get(id);
    if (!current) return;
    const defaults = readRepository(this.#options.db, current);
    if (isDeepStrictEqual(defaults, current.repositoryDefaults)) return current;
    const project = { ...current };
    if (defaults) project.repositoryDefaults = defaults;
    else delete project.repositoryDefaults;
    this.#remember(project);
    const { directory } = this.#options;
    const missing = directory.get("project", id)?.data.folderMissing;
    directory.put({
      kind: "project",
      id,
      data: { ...projectData(project), ...(missing && { folderMissing: true }) },
    });
    return project;
  }

  commands(id: string) {
    const project = this.refreshRepository(id);
    return runnableCommands({
      ...project?.choices,
      repositoryDefaults: project?.repositoryDefaults,
    });
  }

  review({ project, command, allow }: ParsedParams<"projects.reviewRepositoryCommand">) {
    const current = this.refreshRepository(project);
    if (!current) throw new MethodError(errorCode.notFound, "This folder is gone.");
    const entry = current.repositoryDefaults?.commands.find((row) =>
      sameDefinition(row.command, command),
    );
    if (!entry || (allow && entry.state === "blocked"))
      throw new MethodError(
        errorCode.conflict,
        "Repository commands changed. Review whaleshark.json again.",
      );
    this.#transaction((db) =>
      db
        .prepare("INSERT INTO repository_reviews(project,name,definition,allowed) VALUES(?,?,?,?)")
        .run(project, entry.command.name, JSON.stringify(entry.command), allow ? 1 : 0),
    );
    this.refreshRepository(project);
  }

  get size(): number {
    return this.#byId.size;
  }

  /** Reads every stored project and puts each in the directory, in the order they were added. */
  load(): void {
    const rows = this.#options.db
      .prepare(
        `SELECT id, name, path, trust, env, start_agent, start_mode, icon,
          (SELECT value FROM settings WHERE name = 'folder-agents:' || projects.id) AS agent_overrides,
          (SELECT value FROM settings WHERE name = 'folder-archived:' || projects.id) AS archived,
          (SELECT value FROM settings WHERE name = 'folder-commands:' || projects.id) AS commands,
          (SELECT value FROM settings WHERE name = 'folder-mark:' || projects.id) AS folder_mark,
          (SELECT value FROM settings WHERE name = 'git-auto-pull:' || projects.id) AS git_auto_pull,
          (SELECT value FROM settings WHERE name = 'agent-browser-access:' || projects.id) AS agent_browser_access,
          (SELECT value FROM settings WHERE name = 'git-text:' || projects.id) AS git_text,
          (SELECT value FROM settings WHERE name = 'title-instructions:' || projects.id) AS title_instructions
          FROM projects WHERE removed_at IS NULL ORDER BY rowid`,
      )
      .all();
    for (const row of rows) {
      const trust = projectTrustSchema.safeParse(row.trust);
      const env = agentVariablesSchema.safeParse(parseJson(row.env));
      const project: StoredProject = {
        id: String(row.id),
        ...(row.archived === "true" && { archived: true }),
        ...(this.#options.privateRoot &&
          row.path === this.#options.privateRoot + "/" + String(row.id) && { withoutFolder: true }),
        name: String(row.name),
        path: String(row.path),
        trust: trust.success ? trust.data : "ask",
        env: env.success ? env.data : [],
        choices: storedChoices(row),
      };
      this.#remember(project);
      this.#put(project);
    }
  }

  /** A project that was removed, of which the database keeps the name and the last place. */
  removed(id: string): Pick<StoredProject, "id" | "name" | "path"> | undefined {
    const row = this.#options.db
      .prepare("SELECT id, name, path FROM projects WHERE id = ? AND removed_at IS NOT NULL")
      .get(id);
    return row && { id, name: String(row.name), path: String(row.path) };
  }

  list(): StoredProject[] {
    return [...this.#byId.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
  }

  /** Every project, the one added first first. */
  inOrder(): StoredProject[] {
    return [...this.#byId.values()];
  }

  /** Calls the listener after a project was added or removed. */
  onListChange(listener: () => void): void {
    this.#listChanged = listener;
  }

  /** Changes what the project shares, which is not stored. The project must be there. */
  setShared(id: string, shared: SharedAs | undefined): StoredProject {
    const current = this.#byId.get(id)!;
    if (JSON.stringify(current.shared) === JSON.stringify(shared)) return current;
    const project = { ...current, shared };
    this.#remember(project);
    this.#put(project);
    return project;
  }

  get(id: string): StoredProject | undefined {
    return this.#byId.get(id);
  }

  /** The project whose path is this real path. */
  at(realPath: string): StoredProject | undefined {
    return this.#byPath.get(realPath);
  }

  /** The real paths of every project's folder. */
  paths(): IterableIterator<string> {
    return this.#byPath.keys();
  }

  /**
   * A project's worktree settings, read from the database. A stored value this server cannot read
   * gives the default.
   */
  worktreeSettings(id: string): ProjectWorktreeSettings {
    if (!this.#byId.has(id)) {
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    }
    const row = this.#options.db
      .prepare(
        "SELECT copy_ignored, worktree_by_default, default_base, (SELECT value FROM settings WHERE name='worktree-choice:' || projects.id) AS chosen FROM projects WHERE id = ?",
      )
      .get(id);
    const personal = row?.worktree_by_default === 1 || row?.chosen === "true";
    const fromFile = this.get(id)?.repositoryDefaults?.worktreeByDefault;
    const copyIgnored = copyIgnoredSchema.safeParse(parseJson(row?.copy_ignored));
    const defaultBase = worktreeBaseSchema.safeParse(parseJson(row?.default_base));
    return {
      copyIgnored: copyIgnored.success ? copyIgnored.data : [...defaultCopyIgnored],
      worktreeByDefault: personal ? row?.worktree_by_default === 1 : (fromFile ?? false),
      worktreeByDefaultSource: personal
        ? "personal"
        : fromFile === undefined
          ? "default"
          : "repository",
      defaultBase: defaultBase.success ? defaultBase.data : null,
    };
  }

  /** Changes the worktree settings given, in one transaction. */
  setWorktreeSettings(params: ParsedParams<"projects.setWorktreeSettings">): void {
    const { project: id, copyIgnored, worktreeByDefault, defaultBase } = params;
    if (!this.#byId.has(id)) {
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    }
    this.#transaction((db) => {
      if (copyIgnored !== undefined) {
        db.prepare("UPDATE projects SET copy_ignored = ? WHERE id = ?").run(
          JSON.stringify(copyIgnored),
          id,
        );
      }
      if (worktreeByDefault !== undefined) {
        keepValue(db, "worktree-choice:" + id, worktreeByDefault !== null);
        db.prepare("UPDATE projects SET worktree_by_default = ? WHERE id = ?").run(
          worktreeByDefault ? 1 : 0,
          id,
        );
      }
      if (defaultBase !== undefined) {
        db.prepare("UPDATE projects SET default_base = ? WHERE id = ?").run(
          defaultBase === null ? null : JSON.stringify(defaultBase),
          id,
        );
      }
    });
    this.#options.log(`Changed the worktree settings of the project ${id}`);
  }

  checkAdd(realPath: string, withoutFolder = false): void {
    const existing = this.#byPath.get(realPath);
    if (existing) {
      throw new MethodError(
        errorCode.alreadyAdded,
        `${realPath} is already added, as ${existing.name}`,
      );
    }
    if (!withoutFolder) this.checkRoom(realPath);
  }

  /** Refuses a folder when the server holds its most projects. */
  checkRoom(realPath: string): void {
    const { limit } = this.#options;
    if (this.inOrder().filter((project) => !project.withoutFolder).length >= limit) {
      throw new MethodError(
        errorCode.tooManyProjects,
        `The server already holds ${limit} folders, its most, so ${realPath} cannot be added`,
      );
    }
  }

  /** Whether the folder is inside a project that the person does not trust, or not yet. */
  isInsideUntrusted(realPath: string): boolean {
    return [...this.#byId.values()].some(
      ({ path, trust }) => trust !== "trusted" && realPath.startsWith(`${path}/`),
    );
  }

  /**
   * Adds a folder, by its real path, as a project. It is refused when a project has the same path
   * or the server holds its most projects. Its trust is the default one when none is given.
   */
  add(
    realPath: string,
    trust: ProjectTrust = this.#options.defaultTrust(),
    privateId?: string,
    recovery?: Binding,
  ): StoredProject {
    this.checkAdd(realPath, privateId !== undefined);
    const project = {
      id: privateId ?? randomUUID(),
      ...(privateId && { withoutFolder: true as const }),
      name: privateId ? "Without a folder" : projectName(realPath),
      path: realPath,
      trust,
      env: [],
    };
    this.#transaction((db) => {
      db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
        project.id,
        project.name,
        project.path,
        project.trust,
      );
      if (recovery) this.#bindSession(db, project.id, recovery);
    });
    this.#remember(project);
    this.#put(project);
    this.#options.log(`Added the project ${project.id} at ${quote(realPath, maxPathLength)}`);
    this.#listChanged?.();
    return project;
  }

  bindSession(destination: string, binding: Binding) {
    this.#transaction((db) => this.#bindSession(db, destination, binding));
  }

  #bindSession(db: DatabaseSync, destination: string, { session, project, worktree }: Binding) {
    const previous = this.get(project);
    const changed = db
      .prepare(`UPDATE sessions SET project_id = ?, checkout = NULL, worktree_id = NULL
      WHERE id = ? AND project_id = ? AND archived_at IS NULL
      AND worktree_id IS ? AND parent_id IS NULL`)
      .run(destination, session, project, worktree?.id ?? null);
    if (!previous || changed.changes !== 1)
      throw new MethodError(errorCode.notAllowed, "The session's folder changed. Check it again.");
    const history = worktree === undefined ? destination : "session/" + session;
    inheritPreviousFolders(db, history, previous);
    if (worktree) {
      const detached = db
        .prepare(`UPDATE worktrees SET session_id = NULL
        WHERE id = ? AND session_id = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE worktree_id = ?)`)
        .run(worktree.id, session, worktree.id);
      if (detached.changes !== 1)
        throw new MethodError(errorCode.notAllowed, "Another session uses this worktree.");
      rememberPreviousFolder(db, history, worktree.sessionFolder);
    }
  }

  /**
   * Changes a project's name, which the caller has trimmed and checked. A name equal to the
   * current one changes nothing.
   */
  rename(id: string, name: string): StoredProject {
    const current = this.#byId.get(id);
    if (!current) {
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    }
    if (current.name === name) return current;
    this.#transaction((db) => {
      db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, id);
    });
    const project = { ...current, name };
    this.#remember(project);
    this.#put(project);
    this.#options.log(`Renamed the project ${id}`);
    return project;
  }

  setArchived({ id, archived }: ParsedParams<"projects.setArchived">): StoredProject {
    const current = this.#byId.get(id);
    if (!current)
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    if (current.withoutFolder)
      throw new MethodError(errorCode.notAllowed, "This session has no folder to archive.");
    if (Boolean(current.archived) === archived) return current;
    this.#transaction((db) => keepValue(db, "folder-archived:" + id, archived || undefined));
    const project = { ...current };
    if (archived) project.archived = true;
    else delete project.archived;
    this.#remember(project);
    this.#put(project);
    return project;
  }

  promote(current: StoredProject, path: string) {
    const { withoutFolder, ...rest } = current;
    if (!withoutFolder || this.get(current.id) !== current)
      throw new MethodError(errorCode.invalidParams, "The folder changed");
    this.checkAdd(path);
    const project = { ...rest, path, name: projectName(path) };
    this.#transaction((db) => {
      rememberPreviousFolder(db, current.id, current.path);
      db.prepare("UPDATE projects SET name = ?, path = ? WHERE id = ?").run(
        project.name,
        path,
        project.id,
      );
    });
    this.#byPath.delete(current.path);
    this.#remember(project);
    this.#put(project);
    this.#listChanged?.();
    return project;
  }

  setTrust(id: string, trust: ProjectTrust): boolean {
    const current = this.#byId.get(id);
    if (!current) {
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    }
    if (current.trust === trust) return false;
    this.#transaction(() => this.writeTrust(id, trust));
    return this.trustStored(id, trust);
  }

  /**
   * Replaces the project's environment variables, or with `changed` only those of these names.
   * Returns whether they changed.
   */
  setVariables(id: string, sent: AgentVariable[], changed?: readonly string[]): boolean {
    const current = this.#byId.get(id);
    if (!current) {
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    }
    const env = changed ? withChangedEntries(current.env, sent, changed, ({ name }) => name) : sent;
    if (env.length > maxAgentVariables)
      throw new MethodError(
        errorCode.invalidParams,
        `A folder has at most ${maxAgentVariables} environment variables`,
      );
    if (JSON.stringify(current.env) === JSON.stringify(env)) return false;
    this.#transaction((db) => {
      db.prepare("UPDATE projects SET env = ? WHERE id = ?").run(JSON.stringify(env), id);
    });
    const project = { ...current, env };
    this.#remember(project);
    this.#put(project);
    this.#options.log(`Changed the environment variables of the project ${id}`);
    return true;
  }

  /** Changes what was chosen for the project. Null lets it follow this server again. */
  setChoices({
    project: id,
    agentOverride,
    expectedCommands,
    commands,
    ...sent
  }: ParsedParams<"projects.setChoices">): StoredProject {
    const current = this.#byId.get(id);
    if (!current) {
      throw new MethodError(errorCode.notFound, `No folder has the id ${quote(id, 200)}`);
    }
    const saved = current.choices?.commands ?? [];
    if (commands && expectedCommands && !sameCommands(saved, expectedCommands)) {
      throw new MethodError(errorCode.conflict, "Commands changed. Check the list and try again.");
    }
    const agentOverrides = { ...current.choices?.agentOverrides };
    if (agentOverride) {
      const { agent, enabled } = agentOverride;
      if (enabled === null) delete agentOverrides[agent];
      else agentOverrides[agent] = enabled;
      if (!agentOverridesSchema.safeParse(agentOverrides).success)
        throw new MethodError(errorCode.invalidParams, "Reset another folder agent first.");
    }
    const choices = withoutNull({
      ...current.choices,
      agentOverrides,
      ...sent,
      ...(sent.icon !== undefined && { folderMark: sent.folderMark }),
      ...(commands && { commands: savedChoices(commands, saved) }),
    });
    if (isDeepStrictEqual(choices, current.choices ?? {})) return current;
    this.#transaction((db) => {
      if (agentOverride) keepValue(db, "folder-agents:" + id, choices.agentOverrides);
      if (commands !== undefined) keepValue(db, "folder-commands:" + id, choices.commands);
      if (sent.icon !== undefined || sent.folderMark !== undefined)
        keepValue(db, "folder-mark:" + id, choices.folderMark);
      if (sent.gitAutoPull !== undefined)
        keepValue(db, "git-auto-pull:" + id, choices.gitAutoPull ?? null);
      if (sent.agentBrowserAccess !== undefined)
        keepValue(db, "agent-browser-access:" + id, choices.agentBrowserAccess);
      if (sent.gitText !== undefined) keepValue(db, "git-text:" + id, choices.gitText);
      if (sent.titleInstructions !== undefined)
        keepValue(db, "title-instructions:" + id, choices.titleInstructions ?? "");
      db.prepare("UPDATE projects SET start_agent = ?, start_mode = ?, icon = ? WHERE id = ?").run(
        choices.startAgent ? JSON.stringify(choices.startAgent) : null,
        choices.startMode ?? null,
        choices.icon ?? null,
        id,
      );
    });
    const project = { ...current, choices };
    this.#remember(project);
    this.#put(project);
    this.#options.log(`Changed the choices of the project ${id}`);
    return project;
  }

  /** Undoes an `add` that nothing has used yet. */
  takeBack(id: string): void {
    this.#transaction((db) => db.prepare("DELETE FROM projects WHERE id = ?").run(id));
    this.forget(id);
  }

  /**
   * Forgets a project whose row the caller marked removed, and tells clients with its tombstone.
   * Returns false when no project has the id.
   */
  forget(id: string): boolean {
    const project = this.#byId.get(id);
    if (!project) return false;
    this.#listeners.get(id)?.();
    this.#listeners.delete(id);
    this.#byId.delete(id);
    this.#pullResults.delete(id);
    this.onPullChange?.();
    this.#byPath.delete(project.path);
    this.#options.directory.put({ kind: "project", id, data: { removed: true } });
    this.#options.log(`Removed the project ${id}`);
    this.#listChanged?.();
    return true;
  }

  pullStatus(id: string) {
    return this.#pullResults.get(id);
  }

  setPullStatus(id: string, status?: GitAutoPullStatus) {
    if (isDeepStrictEqual(this.pullStatus(id), status)) return;
    if (status) this.#pullResults.set(id, status);
    else this.#pullResults.delete(id);
    const { directory } = this.#options;
    const current = directory.get("project", id);
    if (!current || !this.get(id)) return;
    const data = { ...current.data };
    if (status) data.gitAutoPullStatus = status;
    else delete data.gitAutoPullStatus;
    directory.put({ kind: "project", id, data });
  }

  checkedFolder(id: string, missing: boolean) {
    const { directory } = this.#options;
    const current = directory.get("project", id);
    if (current && current.data.folderMissing !== missing)
      directory.put({ kind: "project", id, data: { ...current.data, folderMissing: missing } });
  }

  relocate(id: string, path: string, identity: string, trust?: ProjectTrust): void {
    const current = this.#byId.get(id)!;
    this.#transaction((db) => {
      rememberPreviousFolder(db, id, current.path);
      db.prepare("UPDATE projects SET path=? WHERE id=?").run(path, id);
      if (trust) this.writeTrust(id, trust);
      saveProjectIdentity(db, id, identity);
    });
    this.#byPath.delete(current.path);
    const project = { ...current, path, ...(trust && { trust }) };
    this.#remember(project);
    this.#put(project);
  }

  writeTrust(id: string, trust: ProjectTrust): void {
    this.#options.db.prepare("UPDATE projects SET trust = ? WHERE id = ?").run(trust, id);
  }

  trustStored(id: string, trust: ProjectTrust): boolean {
    const current = this.#byId.get(id);
    if (current === undefined || current.trust === trust) return false;
    const project = { ...current, trust };
    this.#remember(project);
    this.#put(project);
    this.#options.log(`Set the trust of the project ${id} to ${trust}`);
    return true;
  }

  #transaction(change: (db: DatabaseSync) => void): void {
    const { db } = this.#options;
    db.exec("BEGIN IMMEDIATE");
    try {
      change(db);
      db.exec("COMMIT");
    } catch (error) {
      bestEffort(() => {
        if (db.isTransaction) db.exec("ROLLBACK");
      });
      throw error;
    }
  }

  #remember(project: StoredProject): void {
    const before = this.get(project.id);
    const moved = before?.path !== project.path;
    if (moved || before?.choices?.commands !== project.choices?.commands) {
      const defaults = readRepository(this.#options.db, project);
      if (defaults) project.repositoryDefaults = defaults;
      else delete project.repositoryDefaults;
      if (moved) this.#watch(project);
    }
    this.#byId.set(project.id, project);
    const changed = !before || before.path !== project.path || before.trust !== project.trust;
    if (changed) this.#pullResults.delete(project.id);
    if (
      changed ||
      before.archived !== project.archived ||
      before.choices?.gitAutoPull !== project.choices?.gitAutoPull
    )
      this.onPullChange?.();
    this.#byPath.set(project.path, project);
  }

  #put(project: StoredProject): void {
    const gitAutoPullStatus = this.pullStatus(project.id);
    this.#options.directory.put({
      kind: "project",
      id: project.id,
      data: { ...projectData(project), ...(gitAutoPullStatus && { gitAutoPullStatus }) },
    });
  }
}

function projectData({
  name,
  path,
  trust,
  env,
  shared,
  choices,
  repositoryDefaults,
  withoutFolder,
  archived,
}: StoredProject) {
  return {
    ...(withoutFolder && { withoutFolder }),
    ...(archived && { archived }),
    name,
    path,
    trust,
    ...(env.length ? { env } : {}),
    ...(shared?.key !== undefined && { sharedKey: shared.key }),
    ...(shared?.address !== undefined && { address: shared.address }),
    ...(shared?.apart && { apart: shared.apart }),
    ...choices,
    ...(repositoryDefaults && { repositoryDefaults }),
  };
}

/** A row of the settings with this name, or none for a value that is not there. */
function keepValue(
  db: DatabaseSync,
  name: string,
  value: object | string | boolean | null | undefined,
) {
  if (value !== undefined)
    db.prepare("INSERT OR REPLACE INTO settings(name, value) VALUES (?, ?)").run(
      name,
      JSON.stringify(value),
    );
  else db.prepare("DELETE FROM settings WHERE name = ?").run(name);
}

const isNoGitText = ({ style, rules }: ProjectGitText) => style === "inherit" && rules === "";

function withoutNull({
  agentOverrides,
  commands,
  startAgent,
  startMode,
  icon,
  folderMark,
  agentBrowserAccess,
  gitText,
  gitAutoPull,
  titleInstructions,
}: {
  [Name in keyof ProjectChoices]?: ProjectChoices[Name] | null | undefined;
}): ProjectChoices {
  return {
    ...(agentOverrides && Object.keys(agentOverrides).length && { agentOverrides }),
    ...(commands?.length && { commands }),
    ...(startAgent && { startAgent }),
    ...(startMode && { startMode }),
    ...(typeof icon === "string" && { icon }),
    ...(icon === letterIcon && folderMark && { folderMark }),
    ...(typeof gitAutoPull === "boolean" && { gitAutoPull }),
    ...(typeof agentBrowserAccess === "boolean" && { agentBrowserAccess }),
    ...(gitText && !isNoGitText(gitText) && { gitText }),
    ...(titleInstructions?.trim() && { titleInstructions }),
  };
}

function sameCommands(saved: readonly SavedCommand[], expected: readonly CommandChoice[]) {
  return (
    saved.length === expected.length &&
    saved.every(
      ({ name, line, page = null, setup = false, waitForSetup = false, cleanup = false }, i) => {
        const other = expected[i]!;
        return (
          name === other.name &&
          line === other.line &&
          (other.page === undefined || other.page === page) &&
          (other.cleanup === undefined || other.cleanup === cleanup) &&
          (other.setup === undefined || other.setup === setup) &&
          (other.waitForSetup === undefined || other.waitForSetup === waitForSetup)
        );
      },
    )
  );
}

/** The commands to save. One that was sent without `page` keeps the page it had, also when renamed. */
function savedChoices(sent: readonly CommandChoice[], saved: readonly SavedCommand[]) {
  const names = new Set(sent.map(({ name }) => name));
  const approved = sent.some((command) => command.setup)
    ? undefined
    : saved.find((command) => command.setup);
  const previousCleanup = sent.some((command) => command.cleanup)
    ? undefined
    : saved.find((command) => command.cleanup);
  return sent.map(({ name, line, page, setup, waitForSetup, cleanup }): SavedCommand => {
    const before =
      saved.find((command) => command.name === name) ??
      saved.find((command) => command.line === line && !names.has(command.name));
    const kept = page === undefined ? before?.page : page;
    const clean = cleanup ?? (previousCleanup?.name === name && previousCleanup.line === line);
    const run = setup ?? (approved?.name === name && approved.line === line);
    const wait =
      waitForSetup ?? (before?.name === name && before.line === line && before.waitForSetup);
    return {
      name,
      line,
      ...(kept && { page: kept }),
      ...(clean && { cleanup: true }),
      ...(run && { setup: true }),
      ...(run && wait && { waitForSetup: true }),
    };
  });
}

/** What a row holds of `ProjectChoices`, without a value that this server cannot read. */
function storedChoices(row: Record<string, unknown>): ProjectChoices {
  return withoutNull({
    agentOverrides: agentOverridesSchema.safeParse(parseJson(row.agent_overrides)).data,
    commands: savedCommandsSchema.safeParse(parseJson(row.commands)).data,
    startAgent: newSessionAgentUpdateSchema.safeParse(parseJson(row.start_agent)).data,
    startMode: permissionModeSchema.safeParse(row.start_mode).data,
    icon: projectIconSchema.safeParse(row.icon).data,
    folderMark: folderMarkSchema.safeParse(parseJson(row.folder_mark)).data,
    gitAutoPull:
      row.git_auto_pull === "true" ? true : row.git_auto_pull === "false" ? false : undefined,
    agentBrowserAccess:
      row.agent_browser_access == null ? undefined : row.agent_browser_access === "true",
    gitText: projectGitTextSchema.safeParse(parseJson(row.git_text)).data,
    titleInstructions: titleInstructionsSchema.safeParse(parseJson(row.title_instructions)).data,
  });
}

/** The project as clients get it. */
export function clientProject(project: StoredProject): Project {
  return { id: project.id, ...projectData(project) };
}

function parseJson(text: unknown): unknown {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
