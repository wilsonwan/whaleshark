import { createHash } from "node:crypto";
import { createReadStream, lstatSync, rmSync, type Stats } from "node:fs";
import { join } from "node:path";
import { osReason } from "../exit.ts";
import { readJsonFile, writeJsonFile } from "./json-file.ts";
import { messageText } from "./message-text.ts";
import type { CheckedFile } from "./models.ts";
import { makePrivateFolder } from "./private-folder.ts";

/** The hash of a file as lowercase hex characters. Rejects when the signal aborts. */
export async function hashFile(
  path: string,
  signal?: AbortSignal,
  algorithm: "sha256" | "sha1" = "sha256",
): Promise<string> {
  const hash = createHash(algorithm);
  const streamBytes: AsyncIterable<Buffer> = createReadStream(path, { signal });
  for await (const chunk of streamBytes) hash.update(chunk);
  return hash.digest("hex");
}

/** Whether what is at the path has the checksum of the file. Rejects when the signal aborts. */
export async function hasChecksum(
  path: string,
  file: CheckedFile,
  signal?: AbortSignal,
): Promise<boolean> {
  return "sha1" in file
    ? (await hashFile(path, signal, "sha1")) === file.sha1
    : (await hashFile(path, signal)) === file.sha256;
}

function regularFile(path: string): Stats | undefined {
  try {
    const stats = lstatSync(path);
    return stats.isFile() ? stats : undefined;
  } catch {
    return undefined;
  }
}

interface Checked {
  size: number;
  mtimeMs: number;
}

export interface ModelFilesOptions {
  dataDir: string;
  /** The folder of the files, when it is not `<data>/dictation/models`. */
  directory?: string;
  /** Every file the folder may hold. The record of checked files holds no others. */
  files: readonly Pick<CheckedFile, "file">[];
  log: (line: string) => void;
}

/**
 * The model files, in `<data>/dictation/models` unless given another folder. It touches only the files of its list, and the
 * record `checked.json` of the size and time of each file it has checked.
 */
export class ModelFiles {
  /** The folder of the files. It does not exist until the first write. */
  readonly directory: string;
  readonly #known: ReadonlySet<string>;
  readonly #log: (line: string) => void;
  readonly #checkedPath: string;
  #checked: Map<string, Checked> | undefined;

  constructor(options: ModelFilesOptions) {
    this.directory = options.directory ?? join(options.dataDir, "dictation", "models");
    this.#known = new Set(options.files.map((file) => file.file));
    this.#log = options.log;
    this.#checkedPath = join(this.directory, "checked.json");
  }

  path(file: CheckedFile): string {
    return join(this.directory, file.file);
  }

  /** Makes the folders, with mode 0700, when they are missing. */
  prepare(): void {
    makePrivateFolder(this.directory);
  }

  /** Whether a regular file of the right size is there. It reads none of its content. */
  isPresent(file: CheckedFile): boolean {
    return regularFile(this.path(file))?.size === file.bytes;
  }

  /**
   * Whether the file can be loaded. Its size must be `bytes`, and its checksum is computed only
   * when its size or modification time differ from the ones recorded when it was last checked. A
   * file that fails is deleted and logged. A file that cannot be read is logged and kept.
   * Rejects with the reason of the signal when it aborts, and then changes nothing.
   */
  async verify(file: CheckedFile, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    const path = this.path(file);
    const stats = regularFile(path);
    if (stats === undefined) {
      this.#forget(file);
      return false;
    }
    if (stats.size !== file.bytes) {
      this.#discard(file, `it has ${stats.size} bytes, not ${file.bytes}`);
      return false;
    }
    const recorded = this.#records().get(file.file);
    if (recorded?.size === stats.size && recorded.mtimeMs === stats.mtimeMs) return true;
    let isRight: boolean;
    try {
      isRight = await hasChecksum(path, file, signal);
    } catch (error) {
      signal?.throwIfAborted();
      this.#log(`Cannot read ${file.file}: ${messageText(osReason(error), 300)}`);
      return false;
    }
    signal?.throwIfAborted();
    if (!isRight) {
      this.#discard(file, "its checksum does not match");
      return false;
    }
    this.#store(file, stats);
    return true;
  }

  record(file: CheckedFile): void {
    const stats = regularFile(this.path(file));
    if (stats !== undefined) this.#store(file, stats);
  }

  /** Deletes the file and its record. A file that is not there is fine. */
  remove(file: CheckedFile): void {
    rmSync(this.path(file), { force: true });
    this.#forget(file);
  }

  #discard(file: CheckedFile, reason: string): void {
    this.remove(file);
    this.#log(`Deleted ${file.file}: ${reason}`);
  }

  #records(): Map<string, Checked> {
    if (this.#checked !== undefined) return this.#checked;
    const records = new Map<string, Checked>();
    try {
      const stored = readJsonFile(this.#checkedPath);
      if (typeof stored === "object" && stored !== null) {
        for (const name of this.#known) {
          const entry = (stored as Record<string, unknown>)[name];
          if (typeof entry !== "object" || entry === null) continue;
          const { size, mtimeMs } = entry as Record<string, unknown>;
          if (Number.isFinite(size) && Number.isFinite(mtimeMs)) {
            records.set(name, { size: size as number, mtimeMs: mtimeMs as number });
          }
        }
      }
    } catch (error) {
      this.#log(`Ignoring the record of checked model files: ${messageText(osReason(error), 300)}`);
    }
    this.#checked = records;
    return records;
  }

  #store(file: CheckedFile, stats: Stats): void {
    if (!this.#known.has(file.file)) return;
    this.#records().set(file.file, { size: stats.size, mtimeMs: stats.mtimeMs });
    this.#save();
  }

  #forget(file: CheckedFile): void {
    if (this.#records().delete(file.file)) this.#save();
  }

  #save(): void {
    try {
      writeJsonFile(this.#checkedPath, Object.fromEntries(this.#records()));
    } catch (error) {
      this.#log(
        `Cannot save the record of checked model files: ${messageText(osReason(error), 300)}`,
      );
    }
  }
}
