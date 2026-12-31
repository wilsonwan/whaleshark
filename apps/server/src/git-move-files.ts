import { fileMode } from "./private-files.ts";
import { constants, lstatSync, unlinkSync } from "node:fs";
import {
  lstat,
  open,
  readlink,
  realpath,
  mkdir,
  rmdir,
  link,
  rename,
  symlink,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { errorCode, isGitPath } from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { MethodError } from "./method-error.ts";

export const maxUntrackedBytes = 1024 ** 3;
export const maxMovePaths = 10_000;
export const changed = () =>
  new MethodError(
    errorCode.changed,
    "Files changed during the move. Nothing was moved. Try again.",
  );
export const unsafe = () =>
  new MethodError(errorCode.gitFailed, "The changes could not be carried safely.");
export const tooManyBytes = () =>
  new MethodError(errorCode.tooLarge, "Untracked files exceed 1 GiB.");

export interface BlobEntry {
  mode: string;
  permissions?: number;
  oid: string;
}
export type Entry = BlobEntry | null;
export const same = (a: Entry, b: Entry) =>
  a?.mode === b?.mode &&
  a?.oid === b?.oid &&
  (a?.permissions === undefined || b?.permissions === undefined || a.permissions === b.permissions);
export interface Change {
  path: string;
  base: Entry;
  index: Entry;
  work: Entry;
  clean: Entry;
  sourceFolder?: string;
}
export function sourceBase({ clean, work }: Change): Entry {
  if (clean?.permissions === undefined || work?.permissions === undefined) return clean;
  const permissions =
    clean.mode === work.mode
      ? work.permissions
      : (work.permissions & 0o666) | (clean.mode === "100755" ? 0o100 : 0);
  return { ...clean, permissions };
}

const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const absent = (e: unknown) => isSystemError(e) && e.code === "ENOENT";

export async function statAt(path: string) {
  try {
    return await lstat(path);
  } catch (e) {
    if (!absent(e)) throw e;
    return null;
  }
}

async function parent<T>(
  root: string,
  path: string,
  create: boolean,
  work: (file: string, folder: FileHandle) => Promise<T>,
): Promise<T | null> {
  if (!isGitPath(path)) throw unsafe();
  let folder = await open(root, flags | constants.O_DIRECTORY);
  let expected = root;
  try {
    const current = () => "/proc/self/fd/" + folder.fd;
    if ((await realpath(current())) !== expected) throw unsafe();
    for (const part of path.split("/").slice(0, -1)) {
      const child = join(current(), part);
      if (create && !(await statAt(child))) await mkdir(child);
      const stat = await statAt(child);
      if (!stat?.isDirectory()) {
        if (create) throw unsafe();
        return null;
      }
      const next = await open(child, flags | constants.O_DIRECTORY);
      await folder.close();
      folder = next;
      expected = join(expected, part);
      if ((await realpath(current())) !== expected || (await statAt(join(current(), ".git"))))
        throw unsafe();
    }
    return await work(join(current(), basename(path)), folder);
  } finally {
    await folder.close();
  }
}

async function stream(
  from: FileHandle,
  to: FileHandle | undefined,
  size: number,
  check: () => void,
  algorithm: string,
) {
  const hash = createHash(algorithm).update("blob " + size + "\0");
  const buffer = Buffer.allocUnsafe(Math.min(size + 1, 1024 * 1024));
  let count = 0;
  for (;;) {
    check();
    const { bytesRead } = await from.read(buffer);
    if (!bytesRead) break;
    count += bytesRead;
    if (count > size) throw changed();
    const bytes = buffer.subarray(0, bytesRead);
    hash.update(bytes);
    if (to) await to.writeFile(bytes);
  }
  if (count !== size) throw changed();
  return hash.digest("hex");
}

async function contents(
  file: string,
  algorithm: string,
  check: () => void,
  output?: string,
  limit = Infinity,
): Promise<Entry> {
  const stat = await statAt(file);
  if (!stat || stat.isDirectory()) return null;
  if (stat.size > limit) throw tooManyBytes();
  if (stat.isSymbolicLink()) {
    const target = await readlink(file, { encoding: "buffer" });
    if (target.length !== stat.size) throw changed();
    if (output) {
      const out = await open(output, "wx", fileMode(output));
      try {
        await out.writeFile(target);
      } finally {
        await out.close();
      }
    }
    return {
      mode: "120000",
      oid: createHash(algorithm)
        .update("blob " + target.length + "\0")
        .update(target)
        .digest("hex"),
    };
  }
  if (!stat.isFile()) throw unsafe();
  const input = await open(file, flags);
  try {
    const before = await input.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.ino !== BigInt(stat.ino) ||
      before.dev !== BigInt(stat.dev) ||
      before.size !== BigInt(stat.size)
    )
      throw changed();
    const out = output ? await open(output, "wx", fileMode(output)) : undefined;
    try {
      const oid = await stream(input, out, stat.size, check, algorithm);
      if ((await input.stat({ bigint: true })).ctimeNs !== before.ctimeNs) throw changed();
      const permissions = Number(before.mode & 0o777n);
      return { mode: permissions & 0o100 ? "100755" : "100644", permissions, oid };
    } finally {
      await out?.close();
    }
  } finally {
    await input.close();
  }
}

async function restoreIfVacant(held: string, file: string) {
  if ((await statAt(held))?.isDirectory()) {
    await mkdir(file);
    await rename(held, file);
  } else {
    await link(held, file);
    await unlink(held);
  }
}

export interface Displacement {
  path: string;
  name: string;
  folder: string;
  previous: string | null;
  prepared: string | null;
}

async function removeOwned(path: string, id: string) {
  if ((await fileIdentity(path)) !== id) throw changed();
  await unlink(path);
}

export async function fileIdentity(path: string) {
  const stat = await statAt(path);
  return stat && stat.dev + "/" + stat.ino;
}

export async function stamp(path: string) {
  try {
    const stat = await lstat(path, { bigint: true });
    return [stat.dev, stat.ino, stat.ctimeNs, stat.size, stat.mode].join("/");
  } catch (error) {
    if (!absent(error)) throw error;
    return null;
  }
}

async function identity(folder: FileHandle) {
  const { dev, ino } = await folder.stat({ bigint: true });
  return dev + "/" + ino;
}

export class MoveFiles {
  algorithm: string;
  check: () => void;
  constructor(commit: string, check: () => void) {
    this.algorithm = commit.length === 40 ? "sha1" : "sha256";
    this.check = check;
  }

  async submodule(root: string, path: string) {
    return parent(root, path, false, async (file) => {
      const stat = await statAt(file);
      if (!stat) return false;
      if (!stat.isDirectory()) throw unsafe();
      const dir = await open(file, flags | constants.O_DIRECTORY);
      try {
        return !!(await statAt("/proc/self/fd/" + dir.fd + "/.git"));
      } finally {
        await dir.close();
      }
    });
  }

  folder(root: string, path: string) {
    return parent(root, path, false, (_, folder) => identity(folder));
  }

  stat(root: string, path: string) {
    return parent(root, path, false, statAt);
  }

  size(root: string, path: string) {
    return parent(root, path, false, async (file) => {
      const stat = await statAt(file);
      if (!stat || (!stat.isFile() && !stat.isSymbolicLink())) throw unsafe();
      return stat.size;
    });
  }

  read(root: string, path: string, output?: string, limit?: number) {
    this.check();
    return parent(root, path, false, (file) =>
      contents(file, this.algorithm, this.check, output, limit),
    );
  }

  async resume(root: string, item: Displacement, change: Change) {
    if (item.path !== change.path || !/^\.whaleshark-[a-f0-9-]{36}$/.test(item.name))
      throw unsafe();
    const clean = sourceBase(change);
    const ready = await parent(root, change.path, false, async (file, folder) => {
      if ((await identity(folder)) !== item.folder) throw unsafe();
      const temporary = join(dirname(file), item.name);
      const held = temporary + ".old";
      const previous = await fileIdentity(held);
      const prepared = await fileIdentity(temporary);
      if ((prepared && prepared !== item.prepared) || (previous && previous !== item.previous))
        throw unsafe();
      const current = await fileIdentity(file);
      if (previous) {
        if (!current) await restoreIfVacant(held, file);
        else if (current === item.prepared) {
          if (!same(await contents(file, this.algorithm, this.check), clean)) throw unsafe();
          if (same(await contents(held, this.algorithm, this.check), change.work))
            await this.#discard(held, item.previous, change.work);
          else await this.#restore(held, file, item, clean);
        } else if (current === previous) await unlink(held);
        else throw unsafe();
      } else if (!current && change.work && clean) throw unsafe();
      if (prepared) await this.#discard(temporary, item.prepared, clean);
      return true;
    });
    if (!ready) throw unsafe();
  }

  async #restore(held: string, file: string, item: Displacement, wanted: Entry) {
    if (item.prepared && (await fileIdentity(file)) === item.prepared) {
      if ((await fileIdentity(held)) !== item.previous) throw changed();
      await this.#discard(file, item.prepared, wanted);
    }
    await restoreIfVacant(held, file);
  }

  async #discard(path: string, id: string | null, expected: Entry) {
    const before = await stamp(path);
    if (
      !before ||
      !id ||
      !before.startsWith(id + "/") ||
      !same(await contents(path, this.algorithm, this.check), expected)
    )
      throw changed();
    const stat = lstatSync(path, { bigint: true });
    if ([stat.dev, stat.ino, stat.ctimeNs, stat.size, stat.mode].join("/") !== before)
      throw changed();
    unlinkSync(path);
  }

  async replace(
    root: string,
    path: string,
    expected: Entry,
    wanted: Entry,
    from: string,
    raw: boolean,
    replacedFolders: ReadonlySet<string> | false = false,
    sourceFolder?: string,
    confirm?: () => Promise<void>,
    journal?: (item: Displacement | null) => void,
  ) {
    this.check();
    await parent(root, path, !!wanted, async (file, folder) => {
      if (sourceFolder && (await identity(folder)) !== sourceFolder) throw changed();
      const inPlace = async () => {
        await confirm?.();
        if ((await realpath(dirname(file))) !== dirname(join(root, path))) throw changed();
      };
      const check = () => contents(file, this.algorithm, this.check);
      if (!same(await check(), expected)) throw changed();
      if (same(expected, wanted)) return;
      const temporary = join(dirname(file), ".whaleshark-" + randomUUID());
      const held = temporary + ".old";
      let prepared: string | null = null;
      let item: Displacement | undefined;
      let displaced = false;
      try {
        if (wanted) {
          if (wanted.mode === "120000") {
            let target: Buffer;
            if (raw) {
              const handle = await open(from, flags);
              try {
                const buf = Buffer.alloc(4097);
                const { bytesRead } = await handle.read(buf);
                if (bytesRead === buf.length) throw unsafe();
                target = buf.subarray(0, bytesRead);
              } finally {
                await handle.close();
              }
            } else target = await readlink(from, { encoding: "buffer" });
            await symlink(target, temporary);
            prepared = await fileIdentity(temporary);
          } else {
            const output = await open(temporary, "wx", fileMode(temporary));
            prepared = await fileIdentity(temporary);
            try {
              const input = await open(from, flags);
              try {
                const stat = await input.stat();
                if (
                  !stat.isFile() ||
                  (await stream(input, output, stat.size, this.check, this.algorithm)) !==
                    wanted.oid
                )
                  throw unsafe();
              } finally {
                await input.close();
              }
              await output.chmod(wanted.permissions ?? (wanted.mode === "100755" ? 0o755 : 0o644));
            } finally {
              await output.close();
            }
          }
          if (!same(await contents(temporary, this.algorithm, this.check), wanted)) throw unsafe();
        }
        this.check();
        if (await statAt(held)) throw unsafe();
        item = {
          path,
          name: basename(temporary),
          folder: await identity(folder),
          previous: await fileIdentity(file),
          prepared,
        };
        journal?.(item);
        await inPlace();
        if (expected) {
          await rename(file, held);
          displaced = true;
          if (!same(await contents(held, this.algorithm, this.check), expected)) throw changed();
        } else if (
          replacedFolders &&
          replacedFolders.has(path) &&
          (await statAt(file))?.isDirectory()
        ) {
          const children = [...replacedFolders].filter((child) => child.startsWith(path + "/"));
          for (const child of children.sort((a, b) => b.length - a.length)) {
            this.check();
            await parent(root, child, false, async (dir) => {
              if ((await statAt(dir))?.isDirectory()) {
                await inPlace();
                await rmdir(dir);
              }
            });
          }
          await inPlace();
          await rmdir(file);
        }
        await inPlace();
        if (wanted) await link(temporary, file);
        if (!same(await check(), wanted)) throw changed();
        if (displaced) {
          if (!same(await contents(held, this.algorithm, this.check), expected)) throw changed();
          await inPlace();
          await this.#discard(held, item.previous, expected);
          displaced = false;
        }
      } finally {
        if (displaced && item) await this.#restore(held, file, item, wanted);

        if (prepared) {
          await removeOwned(temporary, prepared);
        }
        if (item) journal?.(null);
      }
    });
  }
}
