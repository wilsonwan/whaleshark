import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  openSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { preparePrivateFolder } from "./backup.ts";
import { octal } from "./database.ts";
import { osReason } from "./exit.ts";

export const logsFolderName = "logs";
export const rawLogFileName = "agents.log";
/** The name the raw log is renamed to once it passes its size. */
export const rotatedRawLogFileName = "agents.log.1";

/** The size past which the raw log is rotated: 16 MiB. */
export const maxRawLogBytes = 16 * 1024 * 1024;
/** The most bytes of an entry's text: 64 KiB. */
export const maxEntryTextBytes = 64 * 1024;
/**
 * The most bytes, as `entryText` counts them, of a text it keeps whole. It counts each UTF-16 code
 * unit as 3 bytes at most, apart from a control character it escapes.
 */
export const maxUncutEntryBytes = maxEntryTextBytes - 3;

/** How long the raw log waits after it failed to open before it tries again. */
const retryMs = 60_000;

/** Where agents write what they report, for debugging. */
export interface RawLogWriter {
  /** Writes one entry: one line with the time, the session's id and the text. */
  write(sessionId: string, text: string): void;
}

export interface RawLogOptions {
  /** The data folder, by its real path. */
  dataDir: string;
  uid: number;
  log: (line: string) => void;
  /** The size past which the file is rotated. */
  maxBytes?: number;
  now?: () => number;
}

/**
 * The raw log: `logs/agents.log` in the data folder, for debugging only. Nothing reads it back.
 * Each entry is one line with the time, the session's id and the text, cut to 64 KiB. Past 16 MiB
 * the file is renamed to `agents.log.1`, replacing the one before, and a new file starts, so the
 * log never holds much more than 32 MiB. `logs/` is created with mode 0700 and the files with
 * mode 0600, by the rules of `backups/`, and no other entry of `logs/` is touched.
 *
 * Writing never fails: a problem is logged once, and the raw log tries again a minute later.
 */
export class RawLog implements RawLogWriter {
  #options: RawLogOptions;
  #folder: string;
  #path: string;
  #fd: number | undefined;
  #size = 0;
  #failedAt: number | undefined;

  constructor(options: RawLogOptions) {
    this.#options = options;
    this.#folder = join(options.dataDir, logsFolderName);
    this.#path = join(this.#folder, rawLogFileName);
  }

  write(sessionId: string, text: string): void {
    const now = (this.#options.now ?? Date.now)();
    if (this.#fd === undefined) {
      if (this.#failedAt !== undefined && now - this.#failedAt < retryMs) return;
      if (!this.#open()) {
        this.#failedAt = now;
        return;
      }
    }
    const line = `${new Date(now).toISOString()} ${sessionId} ${entryText(text)}\n`;
    try {
      this.#size += writeSync(this.#fd as number, line);
    } catch (error) {
      this.#fail(`Cannot write the raw log ${this.#path}: ${osReason(error)}`);
      this.#failedAt = now;
      return;
    }
    if (this.#size > (this.#options.maxBytes ?? maxRawLogBytes)) this.#rotate(now);
  }

  close(): void {
    if (this.#fd === undefined) return;
    try {
      closeSync(this.#fd);
    } catch {
      // Nothing is lost: every entry was written with its own call.
    }
    this.#fd = undefined;
  }

  #open(): boolean {
    try {
      preparePrivateFolder(this.#folder, this.#options.uid, "logs folder");
    } catch (error) {
      this.#fail(`The raw log is off: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    let fd: number;
    try {
      fd = openSync(
        this.#path,
        constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
        0o600,
      );
    } catch (error) {
      this.#fail(`Cannot open the raw log ${this.#path}: ${osReason(error)}`);
      return false;
    }
    try {
      const stats = fstatSync(fd);
      if (!stats.isFile() || stats.uid !== this.#options.uid) {
        throw new Error("it is not a regular file of this user");
      }
      const mode = stats.mode & 0o777;
      // The mode given to open passes through the umask, and an old file may have another.
      if (mode !== 0o600) {
        fchmodSync(fd, 0o600);
        if (stats.size > 0) {
          this.#options.log(`Changed the raw log ${this.#path} from mode ${octal(mode)} to 0600`);
        }
      }
      this.#size = stats.size;
    } catch (error) {
      closeSync(fd);
      this.#fail(`Cannot use the raw log ${this.#path}: ${osReason(error)}`);
      return false;
    }
    this.#fd = fd;
    this.#failedAt = undefined;
    return true;
  }

  #rotate(now: number): void {
    this.close();
    try {
      renameSync(this.#path, join(this.#folder, rotatedRawLogFileName));
    } catch (error) {
      this.#fail(`Cannot rotate the raw log ${this.#path}: ${osReason(error)}`);
      this.#failedAt = now;
    }
  }

  #fail(line: string): void {
    this.close();
    this.#options.log(line);
  }
}

/**
 * An entry's text on one line: control characters are written as `\n`, `\t` or `\uXXXX`, and
 * the result is cut to 64 KiB, ending with `…` when it was cut.
 */
export function entryText(text: string): string {
  const pieces: string[] = [];
  let bytes = 0;
  // Every code unit takes at least one byte, so nothing past this many can be kept.
  const end = Math.min(text.length, maxEntryTextBytes);
  let start = 0;
  let index = 0;
  const flush = () => {
    if (start < index) pieces.push(text.slice(start, index));
  };
  while (index < end) {
    const unit = text.charCodeAt(index);
    let escape: string | undefined;
    let size: number;
    if (unit < 0x20 || unit === 0x7f) {
      escape =
        unit === 10
          ? "\\n"
          : unit === 13
            ? "\\r"
            : unit === 9
              ? "\\t"
              : `\\u${unit.toString(16).padStart(4, "0")}`;
      size = escape.length;
    } else {
      size = unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    }
    if (bytes + size > maxUncutEntryBytes) {
      flush();
      return `${trimSurrogate(pieces.join(""))}…`;
    }
    bytes += size;
    if (escape !== undefined) {
      flush();
      pieces.push(escape);
      start = index + 1;
    }
    index++;
  }
  flush();
  return end < text.length ? `${trimSurrogate(pieces.join(""))}…` : pieces.join("");
}

/** The text without a high surrogate left alone at its end by a cut. */
function trimSurrogate(text: string): string {
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, -1) : text;
}
