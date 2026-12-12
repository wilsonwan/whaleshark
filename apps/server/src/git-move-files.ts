import { constants } from "node:fs";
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
  oid: string;
}
export type Entry = BlobEntry | null;
export const same = (a: Entry, b: Entry) => a?.mode === b?.mode && a?.oid === b?.oid;
export interface Change {
  path: string;
  base: Entry;
  index: Entry;
  work: Entry;
  clean: Entry;
  sourceFolder?: string;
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
      const out = await open(output, "wx", 0o600);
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
    const out = output ? await open(output, "wx", 0o600) : undefined;
    try {
      const oid = await stream(input, out, stat.size, check, algorithm);
      if ((await input.stat({ bigint: true })).ctimeNs !== before.ctimeNs) throw changed();
      return { mode: stat.mode & 0o100 ? "100755" : "100644", oid };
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
      if (!(await statAt(file))?.isDirectory()) return false;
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

  async replace(
    root: string,
    path: string,
    expected: Entry,
    wanted: Entry,
    from: string,
    raw: boolean,
    replacesDirectory = false,
    sourceFolder?: string,
    confirm?: () => Promise<void>,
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
      let prepared = false;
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
            prepared = true;
          } else {
            const output = await open(temporary, "wx", 0o600);
            prepared = true;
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
              await output.chmod(wanted.mode === "100755" ? 0o755 : 0o644);
            } finally {
              await output.close();
            }
          }
          if (!same(await contents(temporary, this.algorithm, this.check), wanted)) throw unsafe();
        }
        this.check();
        await inPlace();
        if (expected) {
          await rename(file, held);
          displaced = true;
          if (!same(await contents(held, this.algorithm, this.check), expected)) throw changed();
        } else if (replacesDirectory && (await statAt(file))?.isDirectory()) await rmdir(file);
        await inPlace();
        if (wanted) await link(temporary, file);
        if (!same(await check(), wanted)) throw changed();
        if (displaced) {
          if (!same(await contents(held, this.algorithm, this.check), expected)) throw changed();
          await inPlace();
          await unlink(held);
          displaced = false;
        }
      } finally {
        if (displaced) await restoreIfVacant(held, file).catch(() => {});
        if (prepared) await unlink(temporary);
      }
    });
  }
}
