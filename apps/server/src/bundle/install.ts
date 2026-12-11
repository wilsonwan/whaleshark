import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  type Stats,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ExitError, exitCode, isSystemError, osReason } from "../exit.ts";
import { quote } from "../log.ts";
import {
  applyUnit,
  programDir,
  ServiceManager,
  unreachableMessage,
  type ServiceContext,
} from "../service.ts";
import { unitText, unusableExecutable } from "../unit.ts";
import { manifestFileName, readManifest, verifyBundle, type BundleManifest } from "./manifest.ts";
import { compareVersions, parseVersion } from "./version.ts";

/** A bundle that the running server was started from. */
export interface RunningBundle {
  dir: string;
  manifest: BundleManifest;
}

const maxShown = 200;
const staleAfterMs = 60 * 60 * 1000;
const partialName = /^\..+\.partial$/;

/**
 * The bundle the running entry belongs to: the folder above the entry's folder, when it holds a
 * `bundle.json`. Returns undefined in a checkout, which has none. Throws an ExitError with
 * `unusable` when the manifest cannot be read, is invalid or does not name this entry, so that a
 * damaged bundle is never taken for a checkout.
 */
export function findRunningBundle(entry: string): RunningBundle | undefined {
  const dir = dirname(dirname(entry));
  let manifest: BundleManifest;
  try {
    manifest = readManifest(dir);
  } catch (error) {
    const cause = (error as Error).cause;
    if (isSystemError(cause) && cause.code === "ENOENT") return undefined;
    throw new ExitError(exitCode.unusable, (error as Error).message);
  }
  if (resolve(dir, manifest.entry) !== entry) {
    throw new ExitError(
      exitCode.unusable,
      `The bundle ${dir} names ${quote(manifest.entry, maxShown)} as its entry, not ${quote(entry, maxShown)}`,
    );
  }
  return { dir, manifest };
}

interface Current {
  target: string;
  manifest: BundleManifest;
}

/**
 * Installs the user service from a bundle: copies it into a folder of its version in the program
 * folder, points `current` at that folder, writes the unit to run the server through `current`,
 * starts or restarts the service, and removes the versions that are no longer needed. Returns the
 * exit code, 4 when the bundle or the program folder cannot be used and 8 when the bundle is
 * older than the installed server. It deletes only what an earlier install made.
 */
export function installBundle(context: ServiceContext, bundle: RunningBundle): number {
  try {
    return run(context, bundle);
  } catch (error) {
    if (!(error instanceof ExitError)) throw error;
    context.err(error.message);
    return error.exitCode;
  }
}

function run(context: ServiceContext, bundle: RunningBundle): number {
  const { manifest } = bundle;
  const problem = verifyBundle(bundle.dir, manifest);
  if (problem !== undefined) {
    throw new ExitError(exitCode.unusable, `The bundle ${bundle.dir} is damaged: ${problem}`);
  }
  const program = programDir(context);
  const current = join(program, "current");
  const badNode = unusableExecutable(join(current, "node"));
  if (badNode !== undefined) {
    context.err(`Cannot install the user service with this Node: ${badNode}`);
    return 1;
  }
  const manager = new ServiceManager(context);
  const unreachable = manager.unreachable();
  if (unreachable !== undefined) {
    context.err(unreachableMessage(unreachable));
    return 1;
  }

  prepareProgramFolder(program, context.uid);
  const previous = readCurrent(program);
  if (previous !== undefined) {
    const older = compareVersions(versionOf(manifest), versionOf(previous.manifest)) < 0;
    if (older) {
      throw new ExitError(
        exitCode.older,
        `This would replace server ${previous.manifest.version} with the older ${manifest.version}.`,
      );
    }
  }

  const copied = placeVersion(program, bundle);
  const moved = previous?.target !== manifest.version;
  swapCurrent(program, manifest.version);

  const code = applyUnit(
    context,
    manager,
    unitText({
      nodePath: join(current, "node"),
      entryPath: join(current, manifest.entry),
    }),
    {
      programChanged: copied || moved,
      announce: (done) => {
        context.out(`Server version: ${manifest.version}`);
        context.out(`Program folder: ${program}`);
        context.out(copied ? "Copied: yes" : "Copied: no, this version was already installed");
        context.out(`Service: ${done}`);
      },
    },
  );
  if (code !== 0) return code;

  const removed = removeOldFolders(context, program, {
    keep: [manifest.version, previous?.target],
    pruneVersions: moved,
  });
  if (removed > 0) context.out(`Removed old folders: ${removed}`);
  return 0;
}

function versionOf(manifest: BundleManifest) {
  const version = parseVersion(manifest.version);
  if (version === undefined) throw new Error(`${manifest.version} is not a version`);
  return version;
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function prepareProgramFolder(program: string, uid: number): void {
  try {
    mkdirSync(dirname(program), { recursive: true });
    try {
      mkdirSync(program, { mode: 0o700 });
    } catch (error) {
      if (!isSystemError(error) || error.code !== "EEXIST") throw error;
    }
  } catch (error) {
    throw new ExitError(
      exitCode.unusable,
      `Cannot create the program folder ${program}: ${osReason(error)}`,
    );
  }
  const stats = lstatSync(program);
  const reason = stats.isSymbolicLink()
    ? "it is a symbolic link"
    : !stats.isDirectory()
      ? "it is not a folder"
      : stats.uid !== uid
        ? "it is not owned by you"
        : (stats.mode & 0o022) !== 0
          ? "it can be written by others"
          : undefined;
  if (reason !== undefined) {
    throw new ExitError(exitCode.unusable, `Cannot use the program folder ${program}: ${reason}`);
  }
}

function readCurrent(program: string): Current | undefined {
  const link = join(program, "current");
  const stats = lstatOrUndefined(link);
  if (stats === undefined) return undefined;
  const refuse = (reason: string) =>
    new ExitError(exitCode.unusable, `Cannot use ${link}: ${reason}`);
  if (!stats.isSymbolicLink()) throw refuse("it is not a symbolic link");
  const target = readlinkSync(link);
  const shown = quote(target, maxShown);
  if (target === "." || target === ".." || target.includes("/")) {
    throw refuse(`it points at ${shown}, which is not a folder name inside ${program}`);
  }
  const folder = join(program, target);
  const folderStats = lstatOrUndefined(folder);
  if (folderStats === undefined || !folderStats.isDirectory()) {
    throw refuse(`it points at ${shown}, which is not a folder`);
  }
  try {
    return { target, manifest: readManifest(folder) };
  } catch (error) {
    throw refuse(`it points at ${shown}, which holds no valid bundle: ${(error as Error).message}`);
  }
}

function sameManifest(a: BundleManifest, b: BundleManifest): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Why the folder is not a copy of the bundle, or undefined when it is one. */
function mismatch(dir: string, manifest: BundleManifest): string | undefined {
  const problem = verifyBundle(dir, manifest);
  if (problem !== undefined) return problem;
  try {
    return sameManifest(readManifest(dir), manifest) ? undefined : "bundle.json differs";
  } catch (error) {
    return (error as Error).message;
  }
}

/** Makes sure `<program>/<version>` holds the bundle. Returns whether it copied. */
function placeVersion(program: string, bundle: RunningBundle): boolean {
  const { manifest } = bundle;
  const versionDir = join(program, manifest.version);
  const stats = lstatOrUndefined(versionDir);
  if (stats !== undefined) {
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new ExitError(
        exitCode.unusable,
        `Cannot use ${versionDir}: it is not a folder made by an install`,
      );
    }
    if (mismatch(versionDir, manifest) === undefined) return false;
  }
  const partial = join(program, `.${manifest.version}.${randomBytes(6).toString("hex")}.partial`);
  try {
    copyBundle(bundle, partial);
    const problem = mismatch(partial, manifest);
    if (problem !== undefined) {
      throw new ExitError(
        exitCode.unusable,
        `The copy of the bundle ${bundle.dir} failed its check: ${problem}`,
      );
    }
    if (stats !== undefined) rmSync(versionDir, { recursive: true, force: true });
    renameSync(partial, versionDir);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    if (error instanceof ExitError) throw error;
    throw new ExitError(
      exitCode.unusable,
      `Cannot copy the bundle into ${versionDir}: ${osReason(error)}`,
    );
  }
  return true;
}

function copyBundle(bundle: RunningBundle, destination: string): void {
  mkdirSync(destination, { mode: 0o755 });
  chmodSync(destination, 0o755);
  const folders = new Set<string>();
  const paths = [...bundle.manifest.files.map((file) => file.path), manifestFileName];
  for (const path of paths) {
    const parts = path.split("/").slice(0, -1);
    for (let length = 1; length <= parts.length; length++) {
      folders.add(parts.slice(0, length).join("/"));
    }
  }
  for (const folder of [...folders].sort()) {
    mkdirSync(join(destination, folder), { mode: 0o755 });
    chmodSync(join(destination, folder), 0o755);
  }
  for (const path of paths) {
    const target = join(destination, path);
    copyFileSync(join(bundle.dir, path), target);
    chmodSync(target, path === "node" ? 0o755 : 0o644);
  }
}

function swapCurrent(program: string, version: string): void {
  const temporary = join(program, `.current.${randomBytes(6).toString("hex")}.link`);
  symlinkSync(version, temporary);
  renameSync(temporary, join(program, "current"));
}

/**
 * Removes the real folders in the program folder that an install left behind: unfinished copies
 * older than an hour and, when `current` moved, every version but the new one and the previous
 * one. Returns how many it removed. Links and every other name are left alone.
 */
function removeOldFolders(
  context: ServiceContext,
  program: string,
  { keep, pruneVersions }: { keep: (string | undefined)[]; pruneVersions: boolean },
): number {
  let removed = 0;
  for (const entry of readdirSync(program, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(program, entry.name);
    const stale =
      partialName.test(entry.name) && Date.now() - lstatSync(path).mtimeMs > staleAfterMs;
    const unneeded =
      pruneVersions && parseVersion(entry.name) !== undefined && !keep.includes(entry.name);
    if (!stale && !unneeded) continue;
    try {
      rmSync(path, { recursive: true, force: true });
      removed++;
    } catch (error) {
      context.err(`Cannot remove ${path}: ${osReason(error)}`);
    }
  }
  return removed;
}
