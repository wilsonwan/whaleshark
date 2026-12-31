import { fileMode } from "../private-files.ts";
import {
  lstatSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { isSystemError, osReason } from "../exit.ts";
import { programDir, ServiceManager, unitDir, type ServiceContext } from "../service.ts";
import { compareVersions, parseVersion } from "../bundle/version.ts";

/** The names and words here are also those of the scripts in `@whaleshark/server-release/setup`. */
export const updateUnitName = "whaleshark-update.service";
const linkName = ".update";
const resultName = ".update-result";
const jobName = /^\.update-([0-9a-f]{12})$/;

export type UpdateState = "download" | "wait" | "install" | "check" | "undo";
export type UpdateOutcome = "done" | "failed" | "cancelled" | "undone";

export interface UpdateJob {
  dir: string;
  run: string;
  version: string;
  /** Who asked: a person who pressed Update, or an app that began it by itself. */
  by: "person" | "itself";
}

function text(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function there(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

export function updatePending(context: ServiceContext): boolean {
  return there(join(programDir(context), linkName));
}

function replace(path: string, content: string): void {
  const partial = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(partial, content, { mode: fileMode(partial) });
    renameSync(partial, path);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}

/** The job in a folder that a hand-over made. Throws an Error when it is not one. */
export function readJob(dir: string): UpdateJob {
  const run = jobName.exec(basename(dir))?.[1];
  const [version = "", by] = (text(join(dir, "job")) ?? "").split(" ");
  if (run === undefined || !parseVersion(version) || (by !== "person" && by !== "itself"))
    throw new Error(`${dir} holds no update`);
  return { dir, run, version, by };
}

export class JobFiles {
  readonly job: UpdateJob;
  #program: string;

  constructor(context: ServiceContext, job: UpdateJob) {
    this.job = job;
    this.#program = programDir(context);
  }

  /** False once another update took the place of this one. */
  get current(): boolean {
    try {
      return readlinkSync(join(this.#program, linkName)) === basename(this.job.dir);
    } catch {
      return false;
    }
  }

  setState(state: UpdateState): void {
    replace(join(this.job.dir, "state"), state);
  }

  /** Says that this start got as far as its work, so it is not one of several that failed. */
  started(): void {
    rmSync(join(this.job.dir, "starts"), { force: true });
  }

  /** Whether a person asked not to wait. */
  get hurried(): boolean {
    return there(join(this.job.dir, "now"));
  }

  /** Who decided the end of the wait. Only the first to decide does. */
  get verdict(): "cancel" | "install" | undefined {
    try {
      return readlinkSync(join(this.job.dir, "verdict")) === "install" ? "install" : "cancel";
    } catch {
      return undefined;
    }
  }

  /** False when a person cancelled first. */
  claimInstall(): boolean {
    try {
      symlinkSync("install", join(this.job.dir, "verdict"));
      return true;
    } catch (error) {
      if (!isSystemError(error) || error.code !== "EEXIST") throw error;
      return this.verdict === "install";
    }
  }

  /** Takes the claim back, after a restart of the computer came before the install. */
  releaseInstall(): void {
    rmSync(join(this.job.dir, "verdict"), { force: true });
  }

  /** The version that ran before the install, kept so that a restarted update can go back to it. */
  get from(): string | undefined {
    return text(join(this.job.dir, "from"));
  }

  set from(version: string) {
    replace(join(this.job.dir, "from"), version);
  }

  /** Why the new server is being taken back, once it is. */
  get undoing(): string | undefined {
    return text(join(this.job.dir, "undo"));
  }

  set undoing(reason: string) {
    replace(join(this.job.dir, "undo"), reason);
  }
}

/**
 * The result stays after its update is gone, for the apps to read. One that cannot be written is
 * only told to `log`, because what it is about has already happened.
 */
export function writeResult(
  context: ServiceContext,
  outcome: UpdateOutcome,
  version: string,
  log: (line: string) => void,
  problem = "",
): void {
  const line = problem
    .replace(/[^\x21-\x7e]+/g, " ")
    .trim()
    .slice(0, 400);
  try {
    if (outcome === "undone") {
      const last = readResult(context);
      if (last?.outcome === "cancelled" && newerThan(last.version, version)) return;
    }
    replace(join(programDir(context), resultName), `${outcome} ${version} ${line}\n`);
  } catch (error) {
    log(`The result of the update could not be written: ${osReason(error)}`);
  }
}

export function readResult(
  context: ServiceContext,
): { outcome: string; version: string; problem: string } | undefined {
  const [outcome, version, ...problem] = (text(join(programDir(context), resultName)) ?? "").split(
    " ",
  );
  return outcome && version ? { outcome, version, problem: problem.join(" ") } : undefined;
}

/**
 * Turns the unit off and removes the waiting update with its download, whether or not one is
 * there. Safe inside the unit's own process: the unit is not stopped.
 */
export function removeUpdate(context: ServiceContext, dir?: string): void {
  const program = programDir(context);
  const link = join(program, linkName);
  let linked: string | undefined;
  try {
    linked = readlinkSync(link);
  } catch {
    linked = undefined;
  }
  const own = dir === undefined ? linked : basename(dir);
  if (dir === undefined || linked === own) {
    const unit = join(unitDir(context), updateUnitName);
    if (there(unit)) {
      const manager = new ServiceManager(context);
      manager.systemctl("disable", updateUnitName);
      rmSync(unit, { force: true });
      manager.systemctl("daemon-reload");
    }
    rmSync(link, { force: true });
  }
  const run = own === undefined ? undefined : jobName.exec(own)?.[1];
  if (run === undefined) return;
  rmSync(join(program, `.stage-${run}`), { recursive: true, force: true });
  rmSync(join(program, `.update-${run}`), { recursive: true, force: true });
}

/** Stops and removes a waiting update, and the result of the last one. */
export function forgetUpdates(context: ServiceContext): void {
  const program = programDir(context);
  if (there(join(unitDir(context), updateUnitName)))
    new ServiceManager(context).systemctl("stop", updateUnitName);
  removeUpdate(context);
  rmSync(join(program, resultName), { force: true });
}

export function newerThan(version: string, other: string): boolean {
  const [a, b] = [parseVersion(version), parseVersion(other)];
  return a !== undefined && b !== undefined && compareVersions(a, b) > 0;
}
