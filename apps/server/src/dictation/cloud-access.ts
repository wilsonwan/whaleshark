import {
  fileMode,
  windowsFiles,
  requireDescriptors,
  privateFile,
  privateFolder,
  tightenFile,
} from "../private-files.ts";
import {
  cloudKeySchema,
  errorCode,
  type CloudProvider,
  type ReadAloudService,
} from "@whaleshark/protocol";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isSystemError } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import { maxJsonFileBytes } from "./json-file.ts";
import { makePrivateFolder } from "./private-folder.ts";

const consents = z.array(
  z.object({
    provider: z.string(),
    address: z.string().optional(),
    at: z.string(),
  }),
);

function inFolder<T>(path: string, create: boolean, use: (folder: string, stats: Stats) => T): T {
  requireDescriptors();
  if (create) makePrivateFolder(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    return use(`/proc/self/fd/${fd}`, fstatSync(fd));
  } finally {
    closeSync(fd);
  }
}

export type Service = CloudProvider | ReadAloudService;
const ownSlots = ["title-api", "record-receiver"] as const;
type KeySlot = Service | (typeof ownSlots)[number];
/** What the keys are for, as messages say it. */
type Purpose = "dictation" | "reading aloud" | "title API" | "record receiver" | "custom limits";

function checkPrivateFile(stats: Stats, purpose: Purpose): void {
  if (!privateFile(stats, process.getuid?.())) {
    throw new Error(`A private ${purpose} file must belong to this user and have mode 0600`);
  }
}

function readPrivate(path: string, limit: number, purpose: Purpose): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = fstatSync(fd);
    checkPrivateFile(stats, purpose);
    if (stats.size > limit) throw new Error("The file is too large");
    const buffer = Buffer.alloc(stats.size + 1);
    if (readSync(fd, buffer) !== stats.size) throw new Error("The file changed while being read");
    return buffer.toString("utf8", 0, stats.size);
  } finally {
    closeSync(fd);
  }
}

function writePrivate(path: string, content: string, purpose: Purpose): void {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing) checkPrivateFile(existing, purpose);
  const next = `${path}.${randomUUID()}`;
  const fd = openSync(next, "wx", fileMode(next));
  try {
    try {
      tightenFile(fd);
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
    renameSync(next, path);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}

export function privateLimitSource(folder: string) {
  function access<T>(create: boolean, use: (path: string) => T) {
    return inFolder(folder, create, (dir, stats) => {
      if (stats.uid !== process.getuid?.() || (stats.mode & 0o7777) !== 0o700)
        throw new Error("The limits folder must belong to this user and have mode 0700");
      return use(join(dir, "source.json"));
    });
  }
  return {
    read() {
      try {
        return access(false, (path) => readPrivate(path, maxJsonFileBytes, "custom limits"));
      } catch (error) {
        if (isSystemError(error) && error.code === "ENOENT") return;
        throw error;
      }
    },
    write(value: string) {
      access(true, (path) => writePrivate(path, value, "custom limits"));
    },
  };
}

export class CloudAccess {
  readonly #folder: string;
  readonly #purpose: Purpose;
  readonly #log: (line: string) => void;
  readonly #reported = new Set<KeySlot>();

  constructor(folder: string, purpose: Purpose, log: (line: string) => void) {
    this.#folder = folder;
    this.#purpose = purpose;
    this.#log = log;
  }

  #keyFile<T>(provider: KeySlot, create: boolean, use: (path: string) => T): T {
    return inFolder(this.#folder, create, (folder) =>
      inFolder(join(folder, "keys"), create, (keys, stats) => {
        if (!privateFolder(stats, process.getuid?.())) {
          throw new Error(
            `The ${this.#purpose} keys folder must belong to this user and have mode 0700`,
          );
        }
        return use(join(keys, provider));
      }),
    );
  }

  readKey(provider: KeySlot): string | undefined {
    if (windowsFiles()) return;
    try {
      const key = this.#keyFile(provider, false, (path) => readPrivate(path, 4096, this.#purpose));
      if (!cloudKeySchema.safeParse(key).success) throw new Error("Invalid key file");
      this.#reported.delete(provider);
      return key;
    } catch (error) {
      if (isSystemError(error) && error.code === "ENOENT") {
        this.#reported.delete(provider);
      } else if (!this.#reported.has(provider)) {
        this.#reported.add(provider);
        this.#log(
          `Ignoring the invalid or inaccessible ${this.#purpose} key${ownSlots.some((slot) => slot === provider) ? "" : ` for ${provider}`}`,
        );
      }
      return undefined;
    }
  }

  setKey(provider: KeySlot, key: string): void {
    if (!cloudKeySchema.safeParse(key).success) {
      throw new MethodError(errorCode.invalidParams, `Invalid ${this.#purpose} key`);
    }
    this.#keyFile(provider, true, (path) => writePrivate(path, key, this.#purpose));
    this.#reported.delete(provider);
  }

  removeKey(provider: KeySlot): void {
    try {
      this.#keyFile(provider, false, (path) => rmSync(path, { force: true }));
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ENOENT") throw error;
    }
    this.#reported.delete(provider);
  }

  #consents(): z.output<typeof consents> {
    try {
      const text = inFolder(this.#folder, false, (folder) =>
        readPrivate(join(folder, "consent.json"), maxJsonFileBytes, this.#purpose),
      );
      return consents.parse(JSON.parse(text));
    } catch {
      return [];
    }
  }

  consented(provider: Service, address: string | null): boolean {
    return this.#consents().some(
      (item) => item.provider === provider && (provider !== "custom" || item.address === address),
    );
  }

  consent(provider: Service, address: string | null, given: boolean, at: string): void {
    const records = this.#consents().filter((item) => item.provider !== provider);
    if (given && provider === "custom") {
      if (!address) {
        throw new MethodError(errorCode.invalidParams, "A custom provider needs an address");
      }
      records.push({ provider, at, address });
    } else if (given) {
      records.push({ provider, at });
    }
    inFolder(this.#folder, true, (folder) =>
      writePrivate(join(folder, "consent.json"), JSON.stringify(records), this.#purpose),
    );
  }
}
