import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  readSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import {
  errorCode,
  maxMcpSecretBytes,
  mcpSecretSchema,
  minSecretLength,
  type McpDefinition,
  type McpServer,
} from "@whaleshark/protocol";
import { makePrivateFolder } from "../dictation/private-folder.ts";
import { MethodError } from "../method-error.ts";

type Transport = McpDefinition["transport"];
export function credentials(transport: Transport) {
  return transport.kind === "command"
    ? { kind: "env" as const, names: transport.secretEnv }
    : { kind: "header" as const, names: transport.secretHeaders };
}

function filenames(transport: Transport) {
  const { kind, names } = credentials(transport);
  return new Set(names.map((name) => kind + "-" + name));
}

export function marked(
  transport: Transport,
  isSet: (name: string) => boolean,
): McpServer["transport"] {
  const mark = (name: string) => ({ name, set: isSet(name) });
  return transport.kind === "command"
    ? { ...transport, secretEnv: transport.secretEnv.map(mark) }
    : { ...transport, secretHeaders: transport.secretHeaders.map(mark) };
}

function unsafe(): never {
  throw new MethodError(errorCode.invalidParams, "Cannot use the private MCP credential file.");
}

export function privateFile(stat: Stats, uid: number) {
  return stat.isFile() && stat.uid === uid && (stat.mode & 0o7777) === 0o600 && stat.nlink === 1;
}

export function shortCredential(value: string) {
  let count = 0;
  for (const _ of value) if (++count === minSecretLength) return false;
  return true;
}

export class Secrets {
  #dataDir: string;
  #uid: number;
  #log: (line: string) => void;

  constructor(dataDir: string, uid: number, log: (line: string) => void = () => {}) {
    this.#log = log;
    this.#dataDir = dataDir;
    this.#uid = uid;
  }

  #folder(id: string | undefined, create: boolean) {
    let path = this.#dataDir;
    for (const part of ["mcp", "secrets", id]) {
      if (part === undefined) break;
      path = join(path, part);
      if (create) makePrivateFolder(path);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return;
      if (!stat.isDirectory() || stat.uid !== this.#uid || (stat.mode & 0o7777) !== 0o700) unsafe();
    }
    return path;
  }

  #read(id: string, kind: "header" | "env", name: string) {
    const opened: number[] = [];
    try {
      let folder = this.#dataDir;
      const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
      for (const part of ["mcp", "secrets", id]) {
        const fd = openSync(join(folder, part), flags | constants.O_DIRECTORY);
        opened.push(fd);
        const stat = fstatSync(fd);
        if (stat.uid !== this.#uid || (stat.mode & 0o7777) !== 0o700) return;
        folder = "/proc/self/fd/" + fd;
      }
      const path = join(folder, kind + "-" + name);
      if (!privateFile(lstatSync(path), this.#uid)) return;
      const fd = openSync(path, flags);
      opened.push(fd);
      if (!privateFile(fstatSync(fd), this.#uid)) return;
      const bytes = Buffer.alloc(maxMcpSecretBytes + 1);
      let size = 0;
      while (size < bytes.length) {
        const count = readSync(fd, bytes, size, bytes.length - size, null);
        if (!count) break;
        size += count;
      }
      if (size > maxMcpSecretBytes || !privateFile(fstatSync(fd), this.#uid)) return;
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, size),
      );
      return mcpSecretSchema.safeParse(text).data;
    } catch {
      return;
    } finally {
      for (const fd of opened) closeSync(fd);
    }
  }

  hasShortCredential(id: string, transport: Transport) {
    const { kind, names } = credentials(transport);
    return names.some((name) => {
      const value = this.#read(id, kind, name);
      return value !== undefined && shortCredential(value);
    });
  }

  values(id: string, transport: Transport) {
    const { kind, names } = credentials(transport);
    const entries: [string, string][] = [];
    for (const name of names) {
      const value = this.#read(id, kind, name);
      if (value === undefined) return;
      entries.push([name, value]);
    }
    return Object.fromEntries(entries);
  }

  list(id: string, transport: Transport) {
    const { kind } = credentials(transport);
    return marked(transport, (name) => this.#read(id, kind, name) !== undefined);
  }

  set(id: string, kind: string, name: string, value: string | null) {
    const folder = this.#folder(id, value !== null);
    if (!folder) return;
    const path = join(folder, kind + "-" + name);
    if (value === null) {
      rmSync(path, { force: true });
      return;
    }
    const old = lstatSync(path, { throwIfNoEntry: false });
    if (old && !privateFile(old, this.#uid)) unsafe();
    const temp = join(folder, randomUUID());
    const fd = openSync(temp, "wx", 0o600);
    try {
      try {
        fchmodSync(fd, 0o600);
        if (!privateFile(fstatSync(fd), this.#uid)) unsafe();
        writeFileSync(fd, value);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, path);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  checkChange(id: string, old: Transport, next: Transport) {
    const folder = this.#folder(id, false);
    if (!folder) return;
    const before = filenames(old);
    const after = filenames(next);
    const changedOrigin =
      old.kind === "http" &&
      next.kind === "http" &&
      new URL(old.url).origin !== new URL(next.url).origin;
    for (const file of before) {
      if (
        changedOrigin &&
        after.has(file) &&
        lstatSync(join(folder, file), { throwIfNoEntry: false })
      )
        throw new MethodError(
          errorCode.invalidParams,
          "Clear the MCP credentials before changing the server origin.",
        );
      if (
        !after.has(file) &&
        lstatSync(join(folder, file), { throwIfNoEntry: false })?.isDirectory()
      )
        unsafe();
    }
    for (const file of after) {
      if (!before.has(file) && lstatSync(join(folder, file), { throwIfNoEntry: false })) unsafe();
    }
  }

  prune(servers: ReadonlyMap<string, { transport: Transport }>) {
    try {
      const root = this.#folder(undefined, false);
      if (!root) return;
      for (const id of readdirSync(root)) {
        if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
          this.pruneServer(id, servers.get(id)?.transport);
      }
    } catch {
      this.#log("Cannot list the MCP credential folders.");
    }
  }

  pruneServer(id: string, transport?: Transport) {
    try {
      if (!transport) return this.remove(id);
      const folder = this.#folder(id, false);
      if (!folder) return;
      const kept = filenames(transport);
      for (const file of readdirSync(folder)) {
        if (kept.has(file)) continue;
        try {
          rmSync(join(folder, file), { force: true });
        } catch {
          this.#log("Cannot remove an unused MCP credential.");
        }
      }
    } catch {
      this.#log("Cannot clean up the MCP credential folder.");
    }
  }

  remove(id: string) {
    const folder = this.#folder(id, false);
    if (folder) rmSync(folder, { recursive: true });
  }
}
