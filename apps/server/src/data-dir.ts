import { folderMode, tightenFolder, owned } from "./private-files.ts";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { ExitError, exitCode, isSystemError, unusable } from "./exit.ts";
import { hostPathError } from "./host-paths.ts";
import { log } from "./log.ts";
import { programs } from "./program.ts";
import { windowsDataDir } from "./windows-data-dir.ts";

export interface DataDirSystem {
  platform: NodeJS.Platform;
  getuid: () => number | undefined;
  windows: ReturnType<typeof windowsDataDir>;
}

const nativeSystem: DataDirSystem = {
  platform: process.platform,
  getuid: () => process.getuid?.(),
  windows: windowsDataDir(programs),
};

export interface DataDir {
  path: string;
  identity: { kind: "posix"; uid: number } | { kind: "windows"; sid: string };
}

export async function prepareDataDir(path: string, system = nativeSystem): Promise<DataDir> {
  if (system.platform === "win32") return prepareWindows(path, system.windows);
  try {
    const uid = system.getuid();
    if (uid === undefined) {
      throw new ExitError(
        exitCode.unusable,
        `Cannot determine the user id for the data folder ${path}`,
      );
    }
    createFolder(path);
    const real = realpathSync(path);
    const stats = statSync(real);
    if (!stats.isDirectory()) {
      throw new ExitError(exitCode.unusable, `The data folder ${real} is not a folder`);
    }
    if (!owned(stats, uid)) {
      throw new ExitError(
        exitCode.unusable,
        `The data folder ${real} belongs to user id ${stats.uid}, not to this user (${uid})`,
      );
    }
    const mode = stats.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      tightenFolder(real);
      log(`Changed the data folder ${real} from mode ${octal(mode)} to 0700`);
    }
    return { path: real, identity: { kind: "posix", uid } };
  } catch (error) {
    if (error instanceof ExitError) throw error;
    throw unusable(`Cannot use the data folder ${path}`, error);
  }
}

function createFolder(path: string, makeParents = true): void {
  try {
    mkdirSync(path, { mode: folderMode(path) });
  } catch (error) {
    if (!isSystemError(error)) throw error;
    if (error.code === "EEXIST") {
      if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
      throw new ExitError(exitCode.unusable, `The data folder ${path} exists and is not a folder`);
    }
    const parent = dirname(path);
    if (!makeParents || error.code !== "ENOENT" || parent === path) throw error;
    createFolder(parent);
    return createFolder(path, false);
  }
  // The umask can remove even the owner's search permission, needed to create the next folder.
  tightenFolder(path);
}

function octal(mode: number): string {
  return mode.toString(8).padStart(4, "0");
}

const sid = z.string().regex(/^S-1-\d+(?:-\d+)+$/);
const permissions = z.union([
  z.strictObject({ kind: z.enum(["missing", "link", "file"]) }),
  z.strictObject({
    kind: z.literal("folder"),
    sid,
    owner: sid,
    protected: z.boolean(),
    rules: z.array(
      z.strictObject({ sid, allow: z.boolean(), fullControl: z.boolean(), flags: z.int() }),
    ),
  }),
]);

// Windows ACE flags OBJECT_INHERIT_ACE and CONTAINER_INHERIT_ACE, with no propagation restrictions.
const inheritToFilesAndFolders = 0x01 | 0x02;

async function prepareWindows(path: string, windows: DataDirSystem["windows"]): Promise<DataDir> {
  const refuse = (reason: string) =>
    new ExitError(exitCode.unusable, `The data folder ${path} ${reason}`);
  const read = async () => permissions.parse(JSON.parse(await windows.read(path)));
  const problem = hostPathError(path, "win32");
  if (problem) throw refuse(`cannot be used: ${problem}`);
  try {
    let result = await read();
    if (result.kind === "missing") {
      try {
        await windows.create(path);
      } catch {
        throw refuse("could not be created with private permissions");
      }
      result = await read();
    }
    if (result.kind === "link") throw refuse("is a symbolic link or junction");
    if (result.kind === "file") throw refuse("is not a folder");
    if (result.kind !== "folder") throw refuse("could not be found after creation");
    const { sid } = result;
    if (result.owner !== sid) throw refuse("belongs to another account");
    if (!result.protected) throw refuse("inherits permissions from its parent");
    if (result.rules.some((rule) => rule.allow && rule.sid !== sid)) {
      throw refuse("allows other accounts access");
    }
    const [rule] = result.rules;
    if (
      result.rules.length !== 1 ||
      !rule.allow ||
      !rule.fullControl ||
      rule.flags !== inheritToFilesAndFolders
    ) {
      throw refuse("must grant only this account full control of the folder, files and subfolders");
    }
    const real = windows.realpath(path);
    const realProblem = hostPathError(real, "win32");
    if (realProblem) throw refuse(`cannot be used: ${realProblem}`);
    return { path: real, identity: { kind: "windows", sid } };
  } catch (error) {
    if (error instanceof ExitError) throw error;
    throw new ExitError(
      exitCode.unusable,
      `Cannot check the owner and permissions of the data folder ${path}`,
    );
  }
}
