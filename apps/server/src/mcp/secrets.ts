import { randomUUID } from "node:crypto";
import {
  closeSync,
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

  list(id: string, transport: Transport) {
    const { kind, names } = credentials(transport);
    if (!names.length) return marked(transport, () => false);
    try {
      const folder = this.#folder(id, false);
      return marked(transport, (name) => {
        const stat =
          folder && lstatSync(join(folder, kind + "-" + name), { throwIfNoEntry: false });
        return (
          !!stat && privateFile(stat, this.#uid) && stat.size > 0 && stat.size <= maxMcpSecretBytes
        );
      });
    } catch {
      return marked(transport, () => false);
    }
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
    for (const file of before) {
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
