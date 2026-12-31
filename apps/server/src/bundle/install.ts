import { folderMode, fileMode, owned } from "../private-files.ts";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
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
import {
  executableFiles,
  manifestFileName,
  readManifest,
  verifyBundle,
  type BundleManifest,
} from "./manifest.ts";
import { compareVersions, parseVersion } from "./version.ts";

export interface RunningBundle {
  dir: string;
  manifest: BundleManifest;
}

const maxShown = 200;
const staleAfterMs = 60 * 60 * 1000;
const partialName = /^\..+\.partial$/;
const replacedName = /^\..+\.replaced$/;
const linkName = /^\.current\.[0-9a-f]+\.link$/;
const restartMarker = ".restart-pending";

/**
 * Undefined in a checkout, which has no `bundle.json`. Throws an ExitError with `unusable` when
 * the manifest cannot be read, is invalid or does not name this entry.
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

/** Where `current` points, and the manifest there: undefined only for `bundleVersion`'s missing folder. */
export interface Current {
  target: string;
  manifest: BundleManifest | undefined;
}

/**
 * Returns the exit code: 4 when the bundle or the program folder cannot be used, 8 when the bundle
 * is older than the installed server. It deletes only what an earlier install made.
 */
export function installBundle(context: ServiceContext, bundle: RunningBundle): number {
  return reported(context, () => {
    const prepared = prepareInstall(context, bundle);
    return typeof prepared === "number" ? prepared : prepared();
  });
}

function reported<T>(context: ServiceContext, step: () => T): T | number {
  try {
    return step();
  } catch (error) {
    if (!(error instanceof ExitError)) throw error;
    context.err(error.message);
    return error.exitCode;
  }
}

/**
 * Checks and copies the bundle, which takes most of the time of an install and leaves the running
 * server alone. Returns the rest of the install, which restarts the server and returns the exit
 * code, or the exit code when the install cannot go on.
 */
export function prepareInstall(
  context: ServiceContext,
  bundle: RunningBundle,
): (() => number) | number {
  return reported(context, () => prepare(context, bundle));
}

function prepare(context: ServiceContext, bundle: RunningBundle): (() => number) | number {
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
  const previous = readCurrent(program, manifest.version);
  const installed = previous?.manifest;
  if (installed !== undefined && compareVersions(versionOf(manifest), versionOf(installed)) < 0) {
    throw new ExitError(
      exitCode.older,
      `This would replace server ${installed.version} with the older ${manifest.version}.`,
    );
  }

  const copied = copyUnlessInstalled(program, bundle);
  return () =>
    reported(context, () => switchTo(context, manager, { program, manifest, previous, copied }));
}

function switchTo(
  context: ServiceContext,
  manager: ServiceManager,
  {
    program,
    manifest,
    previous,
    copied,
  }: {
    program: string;
    manifest: BundleManifest;
    previous: Current | undefined;
    copied: boolean;
  },
): number {
  const current = join(program, "current");
  const moved = previous?.target !== manifest.version;
  const marker = join(program, restartMarker);
  if (moved) markRestart(marker);
  const restartPending = lstatOrUndefined(marker) !== undefined;
  swapCurrent(program, manifest.version);

  const code = applyUnit(
    context,
    manager,
    unitText({
      nodePath: join(current, "node"),
      entryPath: join(current, manifest.entry),
    }),
    {
      programChanged: copied || restartPending,
      announce: (done) => {
        context.out(`Server version: ${manifest.version}`);
        context.out(`Program folder: ${program}`);
        context.out(copied ? "Copied: yes" : "Copied: no, this version was already installed");
        context.out(`Service: ${done}`);
      },
    },
  );
  if (code !== 0) return code;
  if (restartPending) unlinkSync(marker);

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
      mkdirSync(program, { mode: folderMode(program) });
    } catch (error) {
      if (!isSystemError(error) || error.code !== "EEXIST") throw error;
    }
  } catch (error) {
    throw new ExitError(
      exitCode.unusable,
      `Cannot create the program folder ${program}: ${osReason(error)}`,
    );
  }
  const reason = programFolderProblem(program, uid);
  if (reason !== undefined) {
    throw new ExitError(exitCode.unusable, `Cannot use the program folder ${program}: ${reason}`);
  }
}

/**
 * Why the program folder cannot be used, such as "it is a symbolic link", or undefined when it
 * can. The reason holds no path. Throws the error of `lstat` when the folder cannot be looked at.
 */
export function programFolderProblem(program: string, uid: number): string | undefined {
  const stats = lstatSync(program);
  return stats.isSymbolicLink()
    ? "it is a symbolic link"
    : !stats.isDirectory()
      ? "it is not a folder"
      : !owned(stats, uid)
        ? "it is not owned by you"
        : (stats.mode & 0o022) !== 0
          ? "it can be written by others"
          : undefined;
}

/**
 * Reads the `current` link of the program folder: undefined when there is none. Throws an
 * ExitError with `unusable` when it is not a link to a folder of the program folder that holds a
 * valid manifest. An install accepts a missing folder for the same version or an older one.
 */
export function readCurrent(program: string, bundleVersion?: string): Current | undefined {
  const link = join(program, "current");
  const stats = lstatOrUndefined(link);
  if (stats === undefined) return undefined;
  const refuse = (reason: string) =>
    new ExitError(exitCode.unusable, `Cannot use ${link}: ${reason}`);
  if (!stats.isSymbolicLink()) throw refuse("it is not a symbolic link");
  let target: string;
  try {
    target = readlinkSync(link);
  } catch (error) {
    throw refuse(osReason(error));
  }
  const shown = quote(target, maxShown);
  if (target === "." || target === ".." || target.includes("/")) {
    throw refuse(`it points at ${shown}, which is not a folder name inside ${program}`);
  }
  const folder = join(program, target);
  const folderStats = lstatOrUndefined(folder);
  if (folderStats === undefined && bundleVersion !== undefined) {
    const previous = parseVersion(target);
    const next = parseVersion(bundleVersion);
    if (previous && next && (target === bundleVersion || compareVersions(previous, next) < 0))
      return { target, manifest: undefined };
  }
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

function copyProblem(dir: string, manifest: BundleManifest): string | undefined {
  const problem = verifyBundle(dir, manifest);
  if (problem !== undefined) return problem;
  try {
    return sameManifest(readManifest(dir), manifest) ? undefined : "bundle.json differs";
  } catch (error) {
    return (error as Error).message;
  }
}

function copyUnlessInstalled(program: string, bundle: RunningBundle): boolean {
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
    if (copyProblem(versionDir, manifest) === undefined) return false;
  }
  const partial = join(program, `.${manifest.version}.${randomHex()}.partial`);
  try {
    copyBundle(bundle, partial);
    const problem = copyProblem(partial, manifest);
    if (problem !== undefined) {
      throw new ExitError(
        exitCode.unusable,
        `The copy of the bundle ${bundle.dir} failed its check: ${problem}`,
      );
    }
    if (stats !== undefined) {
      renameSync(versionDir, join(program, `.${manifest.version}.${randomHex()}.replaced`));
    }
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
    chmodSync(target, executableFiles.has(path) ? 0o755 : 0o644);
  }
}

function randomHex(): string {
  return randomBytes(6).toString("hex");
}

function markRestart(marker: string): void {
  try {
    closeSync(
      openSync(
        marker,
        constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW,
        fileMode(marker),
      ),
    );
  } catch (error) {
    throw new ExitError(exitCode.unusable, `Cannot write ${marker}: ${osReason(error)}`);
  }
}

/**
 * Points `current` at the version folder by renaming a new link over it, so `current` is always
 * either the old link or the new one. Throws an ExitError with `unusable` on failure.
 */
export function swapCurrent(program: string, version: string): void {
  const temporary = join(program, `.current.${randomHex()}.link`);
  const current = join(program, "current");
  try {
    symlinkSync(version, temporary);
    renameSync(temporary, current);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new ExitError(
      exitCode.unusable,
      `Cannot point ${current} at ${version}: ${osReason(error)}`,
    );
  }
}

function removeOldFolders(
  context: ServiceContext,
  program: string,
  { keep, pruneVersions }: { keep: (string | undefined)[]; pruneVersions: boolean },
): number {
  let removed = 0;
  for (const entry of readdirSync(program, { withFileTypes: true })) {
    const path = join(program, entry.name);
    const stale = () => Date.now() - lstatSync(path).mtimeMs > staleAfterMs;
    const unneeded = entry.isDirectory()
      ? replacedName.test(entry.name) ||
        (partialName.test(entry.name) && stale()) ||
        (pruneVersions && parseVersion(entry.name) !== undefined && !keep.includes(entry.name))
      : entry.isSymbolicLink() && linkName.test(entry.name) && stale();
    if (!unneeded) continue;
    try {
      rmSync(path, { recursive: true, force: true });
      removed++;
    } catch (error) {
      context.err(`Cannot remove ${path}: ${osReason(error)}`);
    }
  }
  return removed;
}
