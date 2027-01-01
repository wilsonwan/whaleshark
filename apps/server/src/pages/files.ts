import { requireDescriptors, hasDescriptors } from "../private-files.ts";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { errorCode, maxPageHtmlBytes, pageHtmlSchema, pageIdSchema } from "@whaleshark/protocol";
import { preparePrivateFolder } from "../backup.ts";
import { MethodError } from "../method-error.ts";
import {
  createPartial,
  finishPartial,
  prepareIfPresent,
  removeStored,
  writeBytes,
} from "../stored-files.ts";

export class PageFiles {
  #folder: string;
  #uid: number | undefined;
  #log: (line: string) => void;

  constructor(dataDir: string, uid: number | undefined, log: (line: string) => void) {
    this.#folder = join(dataDir, "pages");
    this.#uid = uid;
    this.#log = log;
  }

  #inside<T>(work: (folder: string) => T): T {
    requireDescriptors();
    const fd = openSync(
      this.#folder,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      return work(`/proc/self/fd/${fd}`);
    } finally {
      closeSync(fd);
    }
  }

  read(file: string, size: number): string {
    try {
      return this.#inside((folder) => readStoredPage(join(folder, pageIdSchema.parse(file)), size));
    } catch {
      throw new MethodError(errorCode.notFound, "The page file could not be read.");
    }
  }

  write(bytes: Buffer): string {
    try {
      requireDescriptors();
      preparePrivateFolder(this.#folder, this.#uid, "pages folder");
      return this.#inside((folder) => {
        const name = randomUUID();
        const partial = join(folder, name + ".part");
        const fd = createPartial(partial);
        try {
          writePage(fd, bytes, partial, join(folder, name));
          return name;
        } catch (error) {
          this.#remove(partial);
          throw error;
        }
      });
    } catch {
      throw new MethodError(errorCode.storageFull, "The page could not be stored.");
    }
  }

  remove(file: string): void {
    try {
      this.#inside((folder) => this.#remove(join(folder, pageIdSchema.parse(file))));
    } catch {
      this.#log("Cannot remove a page file.");
    }
  }

  #remove(path: string): void {
    removeStored(path, () => this.#log("Cannot remove a page file."));
  }

  prune(kept: ReadonlySet<string>): void {
    if (!hasDescriptors()) return;
    if (!prepareIfPresent(this.#folder, this.#uid, "pages folder")) return;
    this.#inside((folder) => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isDirectory() && !kept.has(entry.name)) this.#remove(join(folder, entry.name));
      }
    });
  }
}

function readStoredPage(path: string, size: number): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size || size > maxPageHtmlBytes)
      throw new Error();
    const bytes = Buffer.alloc(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length !== size) throw new Error();
    const html = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, length),
    );
    return pageHtmlSchema.parse(html);
  } finally {
    closeSync(fd);
  }
}

function writePage(fd: number, bytes: Buffer, partial: string, file: string): void {
  try {
    writeBytes(fd, bytes);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  finishPartial(fd, bytes.length, partial, file);
}
