import { chmodSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { ExitError, exitCode, isSystemError, unusable } from "./exit.ts";
import { log } from "./log.ts";

/**
 * Makes sure the data folder is usable and returns its real path. A missing folder is created
 * with any missing parents, each with mode 0700. An existing folder must be a directory owned by
 * this user, and loses any permission for the group or for others.
 */
export function prepareDataDir(path: string): string {
  let created: string | undefined;
  try {
    created = mkdirSync(path, { recursive: true, mode: 0o700 });
  } catch (error) {
    if (isSystemError(error) && error.code === "EEXIST") {
      throw new ExitError(exitCode.unusable, `The data folder ${path} exists and is not a folder`);
    }
    throw unusable(`Cannot use the data folder ${path}`, error);
  }
  try {
    // The mode given to mkdir passes through the umask, so set it again on what was created.
    if (created !== undefined) {
      for (let folder = path; ; folder = dirname(folder)) {
        chmodSync(folder, 0o700);
        if (folder === created || folder === dirname(folder)) break;
      }
    }
    const real = realpathSync(path);
    const stats = statSync(real);
    if (!stats.isDirectory()) {
      throw new ExitError(exitCode.unusable, `The data folder ${real} is not a folder`);
    }
    const uid = process.getuid?.();
    if (stats.uid !== uid) {
      throw new ExitError(
        exitCode.unusable,
        `The data folder ${real} belongs to user id ${stats.uid}, not to this user (${uid})`,
      );
    }
    const mode = stats.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      chmodSync(real, 0o700);
      log(`Changed the data folder ${real} from mode ${octal(mode)} to 0700`);
    }
    return real;
  } catch (error) {
    if (error instanceof ExitError) throw error;
    throw unusable(`Cannot use the data folder ${path}`, error);
  }
}

function octal(mode: number): string {
  return mode.toString(8).padStart(4, "0");
}
