import { createHash } from "node:crypto";
import {
  errorCode,
  maxIconBytes,
  type ParsedParams,
  type ProjectsIconResult,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { FileCall, privateDataPath } from "./files-call.ts";
import { readBytes, withFile } from "./files-read.ts";
import { systemFiles, type FilesSystem } from "./files-system.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import { iconImage, isIconType } from "./project-icon-image.ts";
import { findIcons } from "./project-icon-search.ts";
import type { Projects } from "./projects.ts";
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

  async read(params: ParsedParams<"projects.icon">): Promise<ProjectsIconResult> {
    const project = this.#options.projects.get(params.project);
    if (!project) {
      throw new MethodError(
        errorCode.notFound,
        `No project has the id ${quote(params.project, 200)}`,
      );
    }
    await this.#turn();
    return this.#limited(project.path, params).finally(() => {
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

  async #limited(
    folder: string,
    params: ParsedParams<"projects.icon">,
  ): Promise<ProjectsIconResult> {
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
      return await Promise.race([this.#find(folder, params, abandon), late]);
    } finally {
      clock.clearTimeout(timer);
    }
  }

  async #find(
    folder: string,
    { types, version }: ParsedParams<"projects.icon">,
    abandon: { abandoned: boolean },
  ): Promise<ProjectsIconResult> {
    const call = await this.#open(folder, abandon);
    if (!call) return { icon: null };
    const drawable = types?.filter(isIconType);
    for (const { path, type } of await findIcons(call)) {
      if (drawable && !drawable.includes(type)) continue;
      const bytes = await this.#bytes(call, path);
      if (!bytes || iconImage(bytes)?.type !== type) continue;
      const found = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
      return {
        icon: {
          version: found,
          type,
          ...(found !== version && { data: bytes.toString("base64") }),
        },
      };
    }
    return { icon: null };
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
