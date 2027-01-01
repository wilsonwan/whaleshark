import { rememberFolders } from "./project-relocation.ts";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  addressKey,
  canShareKey,
  errorCode,
  folderKey,
  folderNameSchema,
  folderOfKey,
  folderMarkSchema,
  type FolderMark,
  followedLists,
  letterIcon,
  type NewSessionAgent,
  newSessionAgentUpdateSchema,
  type ProjectGitText,
  projectGitTextSchema,
  titleInstructionsSchema,
  projectIconSchema,
  projectNameSchema,
  readAddress,
  writeAddress,
  type ParsedParams,
  type ProjectList,
  type RemoteAddress,
} from "@whaleshark/protocol";
import type { RunGit } from "./git-run.ts";
import { MethodError } from "./method-error.ts";
import { readOrigins } from "./project-origins.ts";
import { projectName, type Projects, type SharedAs, type StoredProject } from "./projects.ts";
import type { SavedSettings } from "./saved-settings/index.ts";
import { inTransaction } from "./session-store.ts";
import type { SessionClock } from "./timeline.ts";

/** Remotes change without a sign. They are read again when an app connects, this often at most. */
const readAgainMs = 60_000;
/** An app waits this long at most, so that it seldom sees a project alone that is on others too. */
const startWaitMs = 1000;

const sharedIcon = ({ choices }: StoredProject): string | FolderMark | false =>
  choices?.folderMark ?? choices?.icon ?? false;

interface Options {
  projects: Projects;
  saved: SavedSettings;
  db: DatabaseSync;
  runGit: RunGit;
  clock: SessionClock;
  log: (line: string) => void;
}

/** One thing that is the same for a project on every computer. */
interface SharedValue<Value> {
  list: ProjectList;
  read(kept: unknown): Value | undefined;
  here(project: StoredProject): Value;
  /** Whether nobody chose what is here, so that it is worth nothing to the other computers. */
  isOwnDefault(value: Value, project: StoredProject): boolean;
  use(value: Value, project: StoredProject): void;
}

/**
 * Tells which projects are the same as ones on the person's other computers, and keeps their name,
 * their icon, how their sessions start and how their commits are written the same. Nothing that decides what an agent may do is among it.
 */
export class SharedProjects {
  readonly #options: Options;
  /** The address of each project's repository, or null without one. Absent until it is read. */
  readonly #addresses = new Map<string, RemoteAddress | null>();
  readonly #values: readonly SharedValue<unknown>[];
  #reading: Promise<void> = Promise.resolve();
  #hasStarted = false;
  #readAt = 0;

  constructor(options: Options) {
    this.#options = options;
    const { projects } = options;
    const name: SharedValue<string> = {
      list: followedLists.projectNames,
      read: (kept) => projectNameSchema.safeParse(kept).data,
      here: (project) => project.name,
      isOwnDefault: (value, { path }) => value === projectName(path),
      use: (value, { id }) => void projects.rename(id, value),
    };
    const worktree: SharedValue<boolean | "inherit"> = {
      list: followedLists.projectWorktrees,
      read: (kept) => (typeof kept === "boolean" || kept === "inherit" ? kept : undefined),
      here: ({ id }) => {
        const settings = projects.worktreeSettings(id);
        return settings.worktreeByDefaultSource === "personal"
          ? settings.worktreeByDefault
          : "inherit";
      },
      isOwnDefault: (value) => value === "inherit",
      use: (value, { id }) =>
        projects.setWorktreeSettings({
          project: id,
          worktreeByDefault: value === "inherit" ? null : value,
        }),
    };
    const agent: SharedValue<NewSessionAgent | false> = {
      list: followedLists.projectAgents,
      read: (kept) => (kept === false ? kept : newSessionAgentUpdateSchema.safeParse(kept).data),
      here: ({ choices }) => choices?.startAgent ?? false,
      isOwnDefault: (value) => value === false,
      use: (value, { id }) =>
        void projects.setChoices({ project: id, startAgent: value === false ? null : value }),
    };
    const icon: SharedValue<string | FolderMark | false> = {
      list: followedLists.projectIcons,
      read: (kept) =>
        kept === false
          ? kept
          : typeof kept === "string"
            ? projectIconSchema.safeParse(kept).data
            : folderMarkSchema.safeParse(kept).data,
      here: sharedIcon,
      isOwnDefault: (value) => value === false,
      use: (value, { id }) =>
        void projects.setChoices(
          typeof value === "object"
            ? { project: id, icon: letterIcon, folderMark: value }
            : { project: id, icon: value === false ? null : value },
        ),
    };
    const gitText: SharedValue<ProjectGitText | false> = {
      list: followedLists.projectGitText,
      read: (kept) => (kept === false ? kept : projectGitTextSchema.safeParse(kept).data),
      here: ({ choices }) => choices?.gitText ?? false,
      isOwnDefault: (value) => value === false,
      use: (value, { id }) =>
        void projects.setChoices({
          project: id,
          gitText: value || { style: "inherit", rules: "" },
        }),
    };
    const titleInstructions: SharedValue<string | false> = {
      list: followedLists.projectTitleText,
      read: (kept) => (kept === false ? false : titleInstructionsSchema.safeParse(kept).data),
      here: ({ choices }) => choices?.titleInstructions ?? false,
      isOwnDefault: (value) => value === false,
      use: (value, { id }) =>
        void projects.setChoices({ project: id, titleInstructions: value || "" }),
    };
    this.#values = [
      name,
      worktree,
      agent,
      icon,
      gitText,
      titleInstructions,
    ] as SharedValue<unknown>[];
  }

  start(): void {
    const { saved, projects } = this.#options;
    saved.forgetOldRemovals();
    for (const value of this.#values)
      saved.onTaken(value.list, () => {
        const kept = saved.parts(value.list);
        for (const project of projects.inOrder()) this.#take(value, project, kept);
      });
    saved.onTaken(followedLists.projectsApart, () => this.#join());
    projects.onListChange(() => void this.#readNew());
  }

  /**
   * Reads the projects for the first app that connects. Resolves once that is done or takes too
   * long. Undefined when there is nothing to wait for.
   */
  starting(): Promise<void> | undefined {
    if (this.#hasStarted || this.#options.projects.size === 0) return undefined;
    return this.#waitForStart();
  }

  async #waitForStart(): Promise<void> {
    const { clock } = this.#options;
    const first = this.#readNew();
    let timer: unknown;
    const late = new Promise<void>((resolve) => {
      timer = clock.setTimeout(resolve, startWaitMs);
    });
    await Promise.race([first, late]);
    clock.clearTimeout(timer);
    this.#hasStarted = true;
  }

  /** Resolves once every project there was at the call has its address read. */
  ready(): Promise<void> {
    return this.#readNew();
  }

  /** The project that was just added, with what it has from the person's other computers. */
  async joined({ id }: StoredProject): Promise<StoredProject> {
    await this.ready();
    const project = this.#options.projects.get(id);
    if (!project) throw new MethodError(errorCode.notFound, "This folder is gone.");
    return project;
  }

  /** The first read is left to `starting`. */
  appConnected(): void {
    const now = this.#options.clock.now();
    if (!this.#hasStarted || now - this.#readAt < readAgainMs) return;
    void this.#read(() => this.#options.projects.inOrder());
  }

  /** The project of the repository with this key, also when it is not the one that is shared. */
  withAddress(key: string): StoredProject | undefined {
    return this.#options.projects.inOrder().find(({ id }) => {
      const address = this.#addresses.get(id);
      return address && addressKey(address) === key;
    });
  }

  /** The project here that is the same as one on another computer, by the key that both have. */
  async withKey(key: string): Promise<StoredProject | undefined> {
    await this.ready();
    return this.#options.projects.inOrder().find(({ shared }) => shared?.key === key);
  }

  withFolder(name: string): StoredProject | undefined {
    return this.#options.projects
      .inOrder()
      .find(({ id, path }) => this.#addresses.get(id) === null && basename(path) === name);
  }

  async rename({ id, name }: ParsedParams<"projects.rename">): Promise<StoredProject> {
    await this.ready();
    const project = this.#options.projects.rename(id, name);
    this.#give(followedLists.projectNames, project, name);
    return project;
  }

  async setWorktreeSettings(params: ParsedParams<"projects.setWorktreeSettings">): Promise<void> {
    await this.ready();
    const { projects } = this.#options;
    projects.setWorktreeSettings(params);
    const project = projects.get(params.project);
    if (project && params.worktreeByDefault !== undefined)
      this.#give(followedLists.projectWorktrees, project, params.worktreeByDefault ?? "inherit");
  }

  /** The permission mode is not among what the other computers are given. */
  async setChoices(params: ParsedParams<"projects.setChoices">): Promise<void> {
    await this.ready();
    const project = this.#options.projects.setChoices(params);
    if (params.startAgent !== undefined)
      this.#give(followedLists.projectAgents, project, params.startAgent ?? false);
    if (params.icon !== undefined || params.folderMark !== undefined)
      this.#give(followedLists.projectIcons, project, sharedIcon(project));
    if (params.gitText !== undefined)
      this.#give(followedLists.projectGitText, project, project.choices?.gitText ?? false);
    if (params.titleInstructions !== undefined)
      this.#give(
        followedLists.projectTitleText,
        project,
        project.choices?.titleInstructions ?? false,
      );
  }

  async setApart({ project: id, apart }: ParsedParams<"projects.setApart">): Promise<void> {
    await this.ready();
    const project = this.#options.projects.get(id);
    if (!project) throw new MethodError(errorCode.notFound, "This folder is gone.");
    const key = project.shared?.key;
    if (key === undefined || folderOfKey(key) === null)
      throw new MethodError(
        errorCode.notAllowed,
        "Only a folder without an address can be kept apart from those with the same name.",
      );
    this.#change(followedLists.projectsApart, key, apart || null);
    this.#join();
  }

  relocated(id: string) {
    return this.#read(
      () => this.#options.projects.inOrder().filter((project) => project.id === id),
      id,
    );
  }

  #readNew(): Promise<void> {
    return this.#read(() =>
      this.#options.projects.inOrder().filter(({ id }) => !this.#addresses.has(id)),
    );
  }

  #read(which: () => StoredProject[], relocated?: string): Promise<void> {
    const { runGit, clock, log } = this.#options;
    this.#reading = this.#reading
      .then(async () => {
        this.#readAt = clock.now();
        const selected = which().filter((project) => !project.withoutFolder);
        const origins = await readOrigins(selected, { runGit, clock });
        await rememberFolders(this.#options, origins.keys());
        for (const [{ id }, origin] of origins)
          this.#addresses.set(id, origin === null ? null : readAddress(origin));
        this.#join(relocated);
      })
      .catch((error: unknown) => {
        log(`Could not read where the projects come from: ${String(error)}`);
      });
    return this.#reading;
  }

  /**
   * Gives each project what it shares. Of several clones of one repository here, the one added first
   * is the shared one. Of several folders with one name and no address, nobody can tell which.
   */
  #join(relocated?: string): void {
    const { projects } = this.#options;
    const all = projects.inOrder().filter((project) => !project.withoutFolder);
    const known = new Set(all.map(({ id }) => id));
    for (const id of this.#addresses.keys()) if (!known.has(id)) this.#addresses.delete(id);
    const folders = new Map<string, number>();
    for (const { id, path } of all)
      if (this.#addresses.get(id) === null)
        folders.set(basename(path), (folders.get(basename(path)) ?? 0) + 1);
    const taken = new Set<string>();
    const { saved } = this.#options;
    const apart = saved.parts(followedLists.projectsApart);
    const kept = new Map(this.#values.map(({ list }) => [list, saved.parts(list)]));
    for (const project of all) {
      const address = this.#addresses.get(project.id);
      if (address === undefined) continue;
      const before = project.shared;
      const now = this.#sharedAs(address, project.path, folders, taken, apart);
      if (now?.key !== undefined) taken.add(now.key);
      const next = projects.setShared(project.id, now);
      if (now?.key === undefined || now.apart) continue;
      if (before?.key === now.key && !before.apart) continue;
      if (project.id === relocated) {
        for (const value of this.#values) this.#give(value.list, next, value.here(next));
      } else this.#meet(next, kept);
    }
  }

  #sharedAs(
    address: RemoteAddress | null,
    path: string,
    folders: ReadonlyMap<string, number>,
    taken: ReadonlySet<string>,
    apart: ReadonlyMap<string, unknown>,
  ): SharedAs | undefined {
    if (address) {
      const key = addressKey(address);
      return {
        address: writeAddress(address),
        ...(!taken.has(key) && canShareKey(key) && { key }),
      };
    }
    const name = basename(path);
    const key = folderKey(name);
    if (!folderNameSchema.safeParse(name).success || folders.get(name) !== 1 || !canShareKey(key))
      return undefined;
    return { key, ...(apart.get(key) === true && { apart: true as const }) };
  }

  /** What the person chose elsewhere counts here from now on, or else what they chose here there. */
  #meet(project: StoredProject, kept: ReadonlyMap<ProjectList, ReadonlyMap<string, unknown>>) {
    for (const value of this.#values) {
      const parts = kept.get(value.list)!;
      if (this.#take(value, project, parts)) continue;
      const here = value.here(project);
      if (value.isOwnDefault(here, project)) continue;
      const { saved, db } = this.#options;
      const key = project.shared!.key!;
      if (parts.get(key) === null) this.#change(value.list, key, here);
      else
        saved.tell(
          inTransaction(db, () => saved.offer(value.list, key, here, this.#lastUse(project.id))),
        );
    }
  }

  /** Whether there is a shared value, which the project now has. */
  #take<Value>(
    value: SharedValue<Value>,
    project: StoredProject,
    parts: ReadonlyMap<string, unknown>,
  ): boolean {
    const { shared } = project;
    if (shared?.key === undefined || shared.apart) return false;
    const kept = value.read(parts.get(shared.key));
    if (kept === undefined) return false;
    if (!isDeepStrictEqual(value.here(project), kept)) value.use(kept, project);
    return true;
  }

  #give(list: ProjectList, { shared }: StoredProject, value: unknown): void {
    if (shared?.key === undefined || shared.apart) return;
    if (!isDeepStrictEqual(this.#options.saved.parts(list).get(shared.key), value))
      this.#change(list, shared.key, value);
  }

  #change(list: ProjectList, key: string, value: unknown): void {
    const { db, saved } = this.#options;
    saved.tell(inTransaction(db, () => saved.change(list, new Map([[key, value]]))));
  }

  #lastUse(id: string): number {
    const row = this.#options.db
      .prepare("SELECT max(last_activity) AS last FROM sessions WHERE project_id = ?")
      .get(id);
    return Number(row?.last ?? 0);
  }
}
