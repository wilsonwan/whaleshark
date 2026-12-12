import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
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

  constructor(dataDir: string, uid: number) {
    this.#dataDir = dataDir;
    this.#uid = uid;
  }

  #folder(id: string, create: boolean) {
    let path = this.#dataDir;
    for (const part of ["mcp", "secrets", id]) {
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

  remove(id: string) {
    const folder = this.#folder(id, false);
    if (folder) rmSync(folder, { recursive: true });
  }
}
