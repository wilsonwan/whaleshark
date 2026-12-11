import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxPathLength,
  maxProjectNameLength,
  type Project,
  type ProjectEntity,
  projectTrustSchema,
  type ProjectTrust,
} from "@whaleshark/protocol";
import type { Directory } from "./directory.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";

/**
 * The most projects the production server holds. It keeps the directory's snapshot far below the
 * frame limit. Only a test entry gives the start code another limit.
 */
export const maxProjects = 1000;

/** The name a project gets when nothing is left of its folder's name. */
export const fallbackProjectName = "Project";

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
  defaultTrust: () => ProjectTrust;
}

export type StoredProject = Project & { trust: ProjectTrust };

/**
 * The projects: folders on this machine, added by the user, stored in the database and put in the
 * directory. Every change is one transaction, and the directory changes only after it committed.
 * Everything here is synchronous, so two requests never interleave inside a change.
 */
export class Projects {
  #options: ProjectsOptions;
  #byId = new Map<string, StoredProject>();
  #byPath = new Map<string, StoredProject>();

  constructor(options: ProjectsOptions) {
    this.#options = options;
  }

  /** The number of projects. */
  get size(): number {
    return this.#byId.size;
  }

  /** Reads every stored project and puts each in the directory, in the order they were added. */
  load(): void {
    const rows = this.#options.db
      .prepare("SELECT id, name, path, trust FROM projects ORDER BY rowid")
      .all();
    for (const row of rows) {
      const trust = projectTrustSchema.safeParse(row.trust);
      const project = {
        id: String(row.id),
        name: String(row.name),
        path: String(row.path),
        trust: trust.success ? trust.data : "ask",
      } as const;
      this.#remember(project);
      this.#put(project);
    }
  }

  /** The project with this id. */
  get(id: string): StoredProject | undefined {
    return this.#byId.get(id);
  }

  /** The project whose path is this real path. */
  at(realPath: string): StoredProject | undefined {
    return this.#byPath.get(realPath);
  }

  /**
   * Adds a folder, by its real path, as a project. It is refused when a project has the same path
   * or the server holds its most projects.
   */
  add(realPath: string): StoredProject {
    const existing = this.#byPath.get(realPath);
    if (existing) {
      throw new MethodError(
        errorCode.alreadyAdded,
        `${realPath} is already the project ${existing.name}`,
      );
    }
    const { limit } = this.#options;
    if (this.#byId.size >= limit) {
      throw new MethodError(
        errorCode.tooManyProjects,
        `The server already holds ${limit} projects, its most, so ${realPath} cannot be added`,
      );
    }
    const project = {
      id: randomUUID(),
      name: projectName(realPath),
      path: realPath,
      trust: this.#options.defaultTrust(),
    };
    this.#transaction((db) => {
      db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
        project.id,
        project.name,
        project.path,
        project.trust,
      );
    });
    this.#remember(project);
    this.#put(project);
    this.#options.log(`Added the project ${project.id} at ${quote(realPath, maxPathLength)}`);
    return project;
  }

  /**
   * Changes a project's name, which the caller has trimmed and checked. A name equal to the
   * current one changes nothing.
   */
  rename(id: string, name: string): StoredProject {
    const current = this.#byId.get(id);
    if (!current) {
      throw new MethodError(errorCode.notFound, `No project has the id ${quote(id, 200)}`);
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

  /** Returns whether the trust changed: the trust a project has changes nothing. */
  setTrust(id: string, trust: ProjectTrust): boolean {
    const current = this.#byId.get(id);
    if (!current) {
      throw new MethodError(errorCode.notFound, `No project has the id ${quote(id, 200)}`);
    }
    if (current.trust === trust) return false;
    this.#transaction(() => this.writeTrust(id, trust));
    return this.trustStored(id, trust);
  }

  /** Writes a project's trust. Only the SQL: the caller's transaction commits it. */
  writeTrust(id: string, trust: ProjectTrust): void {
    this.#options.db.prepare("UPDATE projects SET trust = ? WHERE id = ?").run(trust, id);
  }

  /**
   * Follows a committed `writeTrust` in memory, in the directory and in the log. It returns
   * whether the trust changed, and does nothing when it did not.
   */
  trustStored(id: string, trust: ProjectTrust): boolean {
    const current = this.#byId.get(id);
    if (current === undefined || current.trust === trust) return false;
    const project = { ...current, trust };
    this.#remember(project);
    this.#put(project);
    this.#options.log(`Set the trust of the project ${id} to ${trust}`);
    return true;
  }

  /** Runs a change in one transaction. When it or its commit fails, nothing is kept. */
  #transaction(change: (db: DatabaseSync) => void): void {
    const { db } = this.#options;
    db.exec("BEGIN IMMEDIATE");
    try {
      change(db);
      db.exec("COMMIT");
    } catch (error) {
      try {
        if (db.isTransaction) db.exec("ROLLBACK");
      } catch {
        // The error that ended the change is the one to report.
      }
      throw error;
    }
  }

  #remember(project: StoredProject): void {
    this.#byId.set(project.id, project);
    this.#byPath.set(project.path, project);
  }

  #put(project: StoredProject): ProjectEntity {
    return this.#options.directory.put({
      kind: "project",
      id: project.id,
      data: { name: project.name, path: project.path, trust: project.trust },
    }) as ProjectEntity;
  }
}
