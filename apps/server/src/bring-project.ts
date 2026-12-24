import type { DatabaseSync } from "node:sqlite";
import {
  addressKey,
  errorCode,
  readAddress,
  writeAddress,
  type ParsedParams,
  type RemoteAddress,
  type Result,
} from "@whaleshark/protocol";
import type { Clones } from "./clone.ts";
import { eitherWay } from "./clone-either-way.ts";
import type { CloneWays } from "./clone-ways.ts";
import { expandHome, type Folders } from "./folders.ts";
import type { RunGit } from "./git-run.ts";
import { MethodError } from "./method-error.ts";
import { readOrigins } from "./project-origins.ts";
import type { Projects } from "./projects.ts";
import type { SharedProjects } from "./shared-projects.ts";
import type { SessionClock } from "./timeline.ts";
import { usualFolders, type UsualFolder } from "./usual-folders.ts";

/** The most repositories whose address one search reads. */
const maxRead = 500;

interface Options {
  home: string;
  db: DatabaseSync;
  projects: Projects;
  shared: SharedProjects;
  folders: Folders;
  /** The folder for new projects, which may start with `~/`. */
  projectsFolder: () => string;
  clones: Pick<Clones, "list" | "start">;
  gitHub: CloneWays;
  runGit: RunGit;
  clock: SessionClock;
}

type Brought = Result<"projects.bring">;

/** Gives this computer the projects of others, one at a time so that two calls make no two clones. */
export class ProjectBringer {
  readonly #options: Options;
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: Options) {
    this.#options = options;
  }

  bring(params: ParsedParams<"projects.bring">): Promise<Brought> {
    const next = this.#last.then(() =>
      params.folder === undefined
        ? this.#byAddress(params.address!)
        : this.#byFolder(params.folder),
    );
    this.#last = next.catch(() => {});
    return next;
  }

  async #byAddress(text: string): Promise<Brought> {
    const { shared, clones, gitHub } = this.#options;
    const address = readAddress(text);
    if (!address)
      throw new MethodError(
        errorCode.invalidUrl,
        "This is not an HTTPS or SSH address of a repository.",
      );
    const key = addressKey(address);
    await shared.ready();
    const here = shared.withAddress(key);
    if (here) return { project: here.id };
    const running = clones.list().find(({ state, url }) => state === "running" && isAt(url, key));
    if (running) return { clone: running.id };
    const found = await this.#clonesOf(address);
    for (const { path } of found) {
      const project = await this.#add(path);
      if (project) return project;
    }
    return clones.start({ url: writeAddress(address) }, eitherWay(address, gitHub));
  }

  async #byFolder(name: string): Promise<Brought> {
    const { shared } = this.#options;
    await shared.ready();
    const here = shared.withFolder(name);
    if (here) return { project: here.id };
    const named = (await this.#usualFolders()).filter((folder) => folder.name === name);
    const origins = await readOrigins(
      named.filter(({ isRepository }) => isRepository),
      this.#options,
    );
    for (const folder of named) {
      if (folder.isRepository && origins.get(folder) !== null) continue;
      const project = await this.#add(folder.path);
      if (project) return project;
    }
    throw new MethodError(
      errorCode.notFound,
      `There is no folder ${name} where projects usually are on this computer.`,
    );
  }

  /** The folders with a clone of the repository, those named after it first. */
  async #clonesOf(address: RemoteAddress): Promise<UsualFolder[]> {
    const key = addressKey(address);
    const name = key.slice(key.lastIndexOf("/") + 1).toLowerCase();
    const isNamed = (folder: UsualFolder) => Number(folder.name.toLowerCase() === name);
    const repositories = (await this.#usualFolders())
      .filter(({ isRepository }) => isRepository)
      .sort((a, b) => isNamed(b) - isNamed(a))
      .slice(0, maxRead);
    const origins = await readOrigins(repositories, this.#options);
    return repositories.filter((folder) => isAt(origins.get(folder) ?? "", key));
  }

  #usualFolders() {
    const { db, home, projectsFolder } = this.#options;
    const before = db
      .prepare("SELECT DISTINCT path FROM projects ORDER BY rowid DESC")
      .all()
      .map(({ path }) => String(path));
    return usualFolders({ clones: expandHome(projectsFolder(), home), before });
  }

  /** Makes the folder a project, or gives undefined for one that cannot be one. */
  async #add(path: string): Promise<Brought | undefined> {
    const { folders, projects, shared } = this.#options;
    const real = await folders.checkProjectFolder(path).catch((error: unknown) => {
      if (error instanceof MethodError) return undefined;
      throw error;
    });
    if (real !== path) return undefined;
    const project = projects.at(path) ?? projects.add(path);
    await shared.ready();
    return { project: project.id };
  }
}

function isAt(url: string, key: string) {
  const address = readAddress(url);
  return address !== null && addressKey(address) === key;
}
