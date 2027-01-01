import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { fileMode, openPrivateSync, windowsFiles } from "../private-files.ts";
import { phonePublicKeySchema } from "@whaleshark/protocol";
import ssh2, { type ParsedKey } from "ssh2";
import { z } from "zod";
import {
  KeysFileError,
  maxKeysFileBytes,
  type Edit,
  type KeysChange,
  type KeyStore,
} from "./authorized-keys.ts";
import { encodedKey, publicKeyOf, type OwnLine } from "./key-lines.ts";

export interface PrivateFiles {
  read(path: string): string | undefined;
  create(path: string, text: string): void;
  replace(path: string, text: string): void;
}

function check(stats: Stats) {
  const uid = windowsFiles() ? undefined : process.getuid?.();
  if (
    !stats.isFile() ||
    stats.nlink !== 1 ||
    stats.size > maxKeysFileBytes ||
    (uid !== undefined && (stats.uid !== uid || (stats.mode & 0o477) !== 0o400))
  )
    throw new KeysFileError("The SSH file is not private and readable.");
}

export const privateFiles: PrivateFiles = {
  read(path) {
    const before = lstatSync(path, { throwIfNoEntry: false });
    if (!before) return;
    check(before);
    const fd = openPrivateSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const held = fstatSync(fd);
      check(held);
      if (held.dev !== before.dev || held.ino !== before.ino)
        throw new KeysFileError("The SSH file changed.");
      return readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  },
  create(path, text) {
    writeFileSync(path, text, { flag: "wx", mode: fileMode(path), flush: true });
  },
  replace(path, text) {
    const partial = path + "." + randomUUID();
    this.create(partial, text);
    try {
      fileMode(path);
      renameSync(partial, path);
    } finally {
      rmSync(partial, { force: true });
    }
  },
};

function newKey() {
  for (let i = 0; i < 10; i++) {
    const pair = ssh2.utils.generateKeyPairSync("ed25519");
    if (!(ssh2.utils.parseKey(pair.private) instanceof Error)) return pair.private;
  }
  throw new KeysFileError("Cannot generate an SSH host key.");
}

export function hostKey(dataDir: string, files: PrivateFiles): ParsedKey {
  const path = join(dataDir, "ssh-host-ed25519");
  let text = files.read(path);
  if (text === undefined) {
    files.create(path, newKey());
    text = files.read(path);
  }
  const key = text && ssh2.utils.parseKey(text);
  const probe = Buffer.from("Whaleshark host key");
  if (
    !key ||
    key instanceof Error ||
    key.type !== "ssh-ed25519" ||
    !key.isPrivateKey() ||
    key.verify(probe, key.sign(probe)) !== true
  )
    throw new KeysFileError("Invalid SSH host key.");
  return key;
}

const grants = z.array(
  z.strictObject({
    kind: z.enum(["phone", "hub", "link"]),
    id: z.string().regex(/^[0-9a-f]{32}$/),
    key: phonePublicKeySchema,
  }),
);

export function privateGrants(dataDir: string, files: PrivateFiles, changed: () => void): KeyStore {
  const path = join(dataDir, "ssh-grants.json");
  const read = () => {
    try {
      const rows = grants.parse(JSON.parse(files.read(path) ?? "[]"));
      const own: OwnLine[] = rows.map((row) => ({
        ...row,
        key: encodedKey(Buffer.from(row.key, "base64")),
      }));
      return { own, hasElsewhere: () => false };
    } catch {
      throw new KeysFileError("Whaleshark cannot read its private SSH grants.");
    }
  };
  const change = (edit: Edit) => {
    const current = read();
    const { remove, add }: KeysChange = typeof edit === "function" ? edit(current) : edit;
    const kept = current.own.filter((line) => !remove?.(line));
    if (add === undefined && kept.length === current.own.length) return;
    if (add !== undefined) {
      if (
        typeof add === "string" ||
        add.kind === "pair" ||
        add.key !== encodedKey(Buffer.from(publicKeyOf(add.key), "base64")) ||
        kept.some((line) => line.key === add.key || line.id === add.id)
      )
        throw new KeysFileError("The SSH key is invalid or already in use.");
      kept.push(add);
    }
    try {
      const rows = grants.parse(
        kept.map(({ kind, id, key }) => ({ kind, id, key: publicKeyOf(key) })),
      );
      const text = JSON.stringify(rows);
      if (Buffer.byteLength(text) > maxKeysFileBytes)
        throw new KeysFileError("Too many SSH grants.");
      files.replace(path, text);
    } catch {
      throw new KeysFileError("Whaleshark cannot save its private SSH grants.");
    }
    changed();
  };
  return { read, change, removePartials: () => {} };
}
