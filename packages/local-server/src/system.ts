import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";

export function failure(code: string) {
  return Object.assign(new Error(`Local server connection failed (${code})`), { code });
}

export function errorCode(error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "UNKNOWN";
}

export function recordIdentity(stat: BigIntStats) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > 512n) throw failure("EINVAL");
  // Windows can restore the previous file’s creation time when a rename reuses its name.
  return `${stat.dev}:${stat.ino}`;
}

function read(path: string) {
  const id = recordIdentity(lstatSync(path, { bigint: true }));
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (id !== recordIdentity(stat)) throw failure("EINVAL");
    const bytes = Buffer.alloc(Number(stat.size));
    if (readSync(fd, bytes) !== bytes.length || fstatSync(fd).size !== bytes.length)
      throw failure("EINVAL");
    return { id, text: bytes.toString("utf8") };
  } finally {
    closeSync(fd);
  }
}

function write(path: string, text: string) {
  const fd = openSync(path, "wx");
  try {
    try {
      writeFileSync(fd, text);
      return recordIdentity(fstatSync(fd, { bigint: true }));
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
}

export interface LocalSystem {
  platform: NodeJS.Platform;
  realpath(path: string): string;
  files: {
    read(path: string): { id: string; text: string };
    write(path: string, text: string): string;
    rename(from: string, to: string): void;
    remove(path: string): void;
  };
  connect(path: string): Socket;
  listen(path: string, accept: (socket: Socket) => void): Promise<Server>;
}

export function localSystem(platform: NodeJS.Platform): LocalSystem {
  return {
    platform,
    realpath: (path) => realpathSync(path),
    files: { read, write, rename: renameSync, remove: unlinkSync },
    connect: (path) => connect(path),
    listen: (path, accept) =>
      new Promise((resolve, reject) => {
        const server = createServer(accept);
        server.once("error", reject);
        server.listen({ path, exclusive: true }, () => {
          server.off("error", reject);
          server.on("error", () => {});
          resolve(server);
        });
      }),
  };
}
