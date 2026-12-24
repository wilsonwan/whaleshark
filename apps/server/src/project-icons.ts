import { createHash } from "node:crypto";
import {
  errorCode,
  letterIcon,
  maxIconBytes,
  maxIconChoices,
  maxIconChoicesBytes,
  type ParsedParams,
  type ProjectsIconResult,
  type Result,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { FileCall, privateDataPath } from "./files-call.ts";
import { readBytes, withFile } from "./files-read.ts";
import { systemFiles, type FilesSystem } from "./files-system.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import { iconImage, isIconType } from "./project-icon-image.ts";
import { findIcons } from "./project-icon-search.ts";
import type { Projects, StoredProject } from "./projects.ts";
import type { SessionClock } from "./timeline.ts";

export const maxRunningIconSearches = 4;
export const maxWaitingIconSearches = 1_000;
export const iconTimeLimitMs = 10_000;

export interface ProjectIconsOptions {
  projects: Pick<Projects, "get">;
  dataDir: string;
  clock: SessionClock;
  system?: FilesSystem;
}

/**
 * At most 4 searches run at a time over all connections, apart from the limit of the `files.*`
 * calls, and others wait in the order they arrived. Nothing is kept between requests: each looks
 * again, which is how a changed icon is noticed.
 */
export class ProjectIcons {
  readonly #options: ProjectIconsOptions;
  readonly #system: FilesSystem;
  #running = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(options: ProjectIconsOptions) {
    this.#options = options;
    this.#system = options.system ?? systemFiles;
  }

  read(params: ParsedParams<"projects.icon">): Promise<ProjectsIconResult> {
    return this.#inTurn(params.project, async ({ path, choices }, abandon) =>
      choices?.icon === letterIcon
        ? { icon: null }
        : this.#find(path, params, choices?.icon, abandon),
    );
  }

  /** The pictures a person can choose from, the best first. */
  choices(params: ParsedParams<"projects.icons">): Promise<Result<"projects.icons">> {
    return this.#inTurn(params.project, async ({ path }, abandon) => {
      const icons: Result<"projects.icons">["icons"] = [];
      let left = maxIconChoicesBytes;
      for await (const { path: icon, type, version, bytes } of this.#pictures(
        path,
        params.types,
        undefined,
        abandon,
      )) {
        if (icons.length >= maxIconChoices) break;
        if (bytes.length > left || icons.some((other) => other.version === version)) continue;
        left -= bytes.length;
        icons.push({ path: icon, type, version, data: bytes.toString("base64") });
      }
      return { icons };
    });
  }

  async #inTurn<T>(
    id: string,
    look: (project: StoredProject, abandon: { abandoned: boolean }) => Promise<T>,
  ): Promise<T> {
    const project = this.#options.projects.get(id);
    if (!project) {
      throw new MethodError(errorCode.notFound, `No project has the id ${quote(id, 200)}`);
    }
    await this.#turn();
    return this.#limited((abandon) => look(project, abandon)).finally(() => {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#running--;
    });
  }

  #turn(): Promise<void> | void {
    if (this.#running < maxRunningIconSearches) {
      this.#running++;
      return;
    }
    if (this.#waiting.length >= maxWaitingIconSearches) {
      throw new MethodError(
        errorCode.filesBusy,
        "The server is reading too many files at once. Try again in a moment.",
      );
    }
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  async #limited<T>(look: (abandon: { abandoned: boolean }) => Promise<T>): Promise<T> {
    const { clock } = this.#options;
    const abandon = { abandoned: false };
    let timer: unknown;
    const late = new Promise<never>((_, reject) => {
      timer = clock.setTimeout(() => {
        abandon.abandoned = true;
        reject(
          new MethodError(
            errorCode.timedOut,
            "Looking for the project's icon took longer than 10 seconds.",
          ),
        );
      }, iconTimeLimitMs);
    });
    try {
      return await Promise.race([look(abandon), late]);
    } finally {
      clock.clearTimeout(timer);
    }
  }

  async #find(
    folder: string,
    { types, version: held }: ParsedParams<"projects.icon">,
    chosen: string | undefined,
    abandon: { abandoned: boolean },
  ): Promise<ProjectsIconResult> {
    for await (const { type, version, bytes } of this.#pictures(folder, types, chosen, abandon))
      return {
        icon: { version, type, ...(version !== held && { data: bytes.toString("base64") }) },
      };
    return { icon: null };
  }

  /** The project's pictures of these types, the chosen one before the best of the others. */
  async *#pictures(
    folder: string,
    types: readonly string[] | undefined,
    chosen: string | undefined,
    abandon: { abandoned: boolean },
  ) {
    const call = await this.#open(folder, abandon);
    if (!call) return;
    const drawable = types?.filter(isIconType);
    const found = await findIcons(call);
    const first = found.filter(({ path }) => path === chosen);
    for (const { path, type } of first.concat(found.filter((icon) => !first.includes(icon)))) {
      if (drawable && !drawable.includes(type)) continue;
      const bytes = await this.#bytes(call, path);
      if (!bytes || iconImage(bytes)?.type !== type) continue;
      const version = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
      yield { path, type, version, bytes };
    }
  }

  async #open(folder: string, abandon: { abandoned: boolean }): Promise<FileCall | undefined> {
    const { dataDir, clock } = this.#options;
    let root: Buffer;
    let dataPath: string | undefined;
    try {
      root = await this.#system.realPath(Buffer.from(folder));
      dataPath = privateDataPath(root.toString(), dataDir, undefined);
    } catch (error) {
      if (isSystemError(error) || error instanceof MethodError) return undefined;
      throw error;
    }
    return new FileCall({
      root,
      dataPath,
      system: this.#system,
      runGit: () => Promise.reject(new Error("Looking for an icon runs no Git command")),
      startedAt: clock.now(),
      abandon,
    });
  }

  async #bytes(call: FileCall, path: string): Promise<Buffer | undefined> {
    try {
      return await withFile(call, path, async (file, stat) => {
        if (stat.size > BigInt(maxIconBytes)) return undefined;
        return readBytes(call, file, 0, Number(stat.size));
      });
    } catch (error) {
      if (error instanceof MethodError) return undefined;
      throw error;
    }
  }
}
