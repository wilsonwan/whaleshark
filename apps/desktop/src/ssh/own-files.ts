import { generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { linux, type Platform } from "../platform";
import type { Trust } from "./command";
import type { MachineEntry } from "./entry";

const keyType = "ssh-ed25519";
const folderName = "ssh";
const keyName = "id_ed25519";

function text(value: string | Uint8Array): Buffer {
  const bytes = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

const number = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

/** An Ed25519 key as an unencrypted private key file of OpenSSH, whose format is `openssh-key-v1`. */
function privateKeyText(seed: Buffer, publicKey: Buffer): string {
  const publicBlob = Buffer.concat([text(keyType), text(publicKey)]);
  const check = randomBytes(4);
  const secret = Buffer.concat([
    check,
    check,
    publicBlob,
    text(Buffer.concat([seed, publicKey])),
    text("whaleshark"),
  ]);
  const padding = Buffer.from(
    Array.from({ length: (8 - (secret.length % 8)) % 8 }, (_, i) => i + 1),
  );
  const body = Buffer.concat([
    Buffer.from("openssh-key-v1\0"),
    text("none"),
    text("none"),
    text(""),
    number(1),
    text(publicBlob),
    text(Buffer.concat([secret, padding])),
  ]);
  const lines = body.toString("base64").match(/.{1,70}/g)!;
  const label = "OPENSSH PRIVATE KEY";
  return [`-----BEGIN ${label}-----`, ...lines, `-----END ${label}-----`, ""].join("\n");
}

function newKey() {
  const pair = generateKeyPairSync("ed25519");
  const { d } = pair.privateKey.export({ format: "jwk" });
  const { x } = pair.publicKey.export({ format: "jwk" });
  const publicKey = Buffer.from(x!, "base64url");
  return { publicKey, file: privateKeyText(Buffer.from(d!, "base64url"), publicKey) };
}

/**
 * The app's own SSH files, in its data folder: a key pair of its own, and the host keys that
 * connections came with. It never touches the person's `~/.ssh`.
 */
export class OwnSshFiles {
  readonly #folder: string;
  readonly #platform: Platform;

  constructor(dataFolder: string, platform: Platform = linux) {
    this.#platform = platform;
    this.#folder = platform.paths.join(dataFolder, folderName);
  }

  /** The app's public key, in base64. The first call makes the key pair. */
  publicKey(): string {
    const known = this.#path(`${keyName}.pub`);
    try {
      const [type, encoded = ""] = readFileSync(known, "utf8").split(" ");
      const blob = Buffer.from(encoded, "base64");
      readFileSync(this.#path(keyName));
      if (type === keyType && blob.length === 51) return blob.subarray(-32).toString("base64");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const { publicKey, file } = newKey();
    const blob = Buffer.concat([text(keyType), text(publicKey)]);
    this.#write(keyName, file);
    this.#write(`${keyName}.pub`, `${keyType} ${blob.toString("base64")} whaleshark\n`);
    return publicKey.toString("base64");
  }

  /** The app's public key, as `authorized_keys` holds it. */
  publicLine(): string {
    const blob = Buffer.concat([text(keyType), text(Buffer.from(this.publicKey(), "base64"))]);
    return `${keyType} ${blob.toString("base64")} whaleshark`;
  }

  trust({ id, hostKeys = [], ownKey }: Pick<MachineEntry, "id" | "hostKeys" | "ownKey">): Trust {
    const alias = `whaleshark-${id}`;
    const name = `known-${id}`;
    this.#write(
      name,
      hostKeys.map(({ type, encoded }) => `${alias} ${type} ${encoded}\n`).join(""),
    );
    return {
      knownHosts: this.#path(name),
      alias,
      ...(ownKey && { identity: this.#path(keyName) }),
    };
  }

  /** For the addresses that the server of a connection told. */
  trustWays({ id, hostKeys, ownKey }: Pick<MachineEntry, "id" | "hostKeys" | "ownKey">): Trust {
    return this.trust({ id: `${id}-ways`, hostKeys, ownKey });
  }

  forget(id: string): void {
    for (const name of [id, `${id}-ways`]) {
      try {
        rmSync(this.#path(`known-${name}`), { force: true });
      } catch {
        continue;
      }
    }
  }

  #path(name: string): string {
    return this.#platform.paths.join(this.#folder, name);
  }

  #write(name: string, content: string): void {
    const { directoryMode, fileMode } = this.#platform;
    mkdirSync(this.#folder, { recursive: true, mode: directoryMode });
    if (directoryMode !== undefined) chmodSync(this.#folder, directoryMode);
    const partial = `${this.#path(name)}.tmp`;
    rmSync(partial, { force: true });
    writeFileSync(partial, content, { mode: fileMode, flag: "wx" });
    renameSync(partial, this.#path(name));
  }
}
