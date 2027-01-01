import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errorCode, secretValueSchema, maxSecretBytes } from "@whaleshark/protocol";
import { makePrivateFolder } from "./dictation/private-folder.ts";
import type { GivenSecrets } from "./given-secrets.ts";
import { MethodError } from "./method-error.ts";
import {
  folderMode,
  openPrivateSync,
  privateFile,
  privateFolder,
  tightenFile,
} from "./private-files.ts";
import type { SessionClock } from "./timeline.ts";

const lifetime = 24 * 60 * 60 * 1000;
const owner = (session: string) => createHash("sha256").update(session).digest("hex");
const unavailable = () =>
  new MethodError(
    errorCode.failed,
    "Could not use private message files. Check storage and retry.",
  );

export class MessageSecrets {
  #root: string;
  #uid: number | undefined;
  #clock: SessionClock;
  #active = new Map<string, { expires: number; session: string }>();
  #timer?: unknown;

  constructor(dataDir: string, uid: number | undefined, clock: SessionClock) {
    this.#root = join(dataDir, "message-secrets");
    this.#uid = uid;
    this.#clock = clock;
    if (!lstatSync(this.#root, { throwIfNoEntry: false })) return;
    this.#check();
    for (const file of readdirSync(this.#root)) {
      const match = /^(\d+)-([a-f0-9]{64})-[a-f0-9-]{36}$/.exec(file);
      if (match)
        this.#active.set(join(this.#root, file), { expires: Number(match[1]), session: match[2]! });
    }
    this.#expire();
  }
  #check() {
    folderMode(this.#root);
    if (!privateFolder(lstatSync(this.#root), this.#uid)) throw unavailable();
  }
  close() {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
  #expire() {
    this.close();
    if (!this.#active.size) return;
    this.#check();
    const now = this.#clock.now();
    let next = Infinity;
    for (const [path, { expires }] of this.#active) {
      if (expires > now) {
        next = Math.min(next, expires);
        continue;
      }
      if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
      this.#active.delete(path);
    }
    if (next !== Infinity) this.#timer = this.#clock.setTimeout(() => this.#wake(), next - now);
  }
  #wake() {
    try {
      this.#expire();
    } catch {
      this.#timer = this.#clock.setTimeout(() => this.#wake(), 1000);
    }
  }
  recover(session: string, held: GivenSecrets) {
    if (!this.#active.size) return;
    const id = owner(session);
    this.#check();
    for (const [path, file] of this.#active) {
      if (file.session !== id || file.expires <= this.#clock.now()) continue;
      if (!lstatSync(path, { throwIfNoEntry: false })) continue;
      const fd = openPrivateSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!privateFile(stat, this.#uid) || stat.size > maxSecretBytes) throw unavailable();
        const value = readFileSync(fd, "utf8");
        if (!secretValueSchema.safeParse(value).success) throw unavailable();
        held.add(-1, value);
      } finally {
        closeSync(fd);
      }
    }
  }
  give(session: string, secrets: readonly { name: string; value: string }[], held: GivenSecrets) {
    const expires = this.#clock.now() + lifetime;
    const id = owner(session);
    const files: string[] = [];
    const instructions = [
      "Read these temporary secrets from private files in commands only. Never print or copy their contents. Access ends after 24 hours.",
    ];
    try {
      makePrivateFolder(this.#root);
      this.#check();
      for (const { name, value } of secrets) {
        const path = join(this.#root, expires + "-" + id + "-" + randomUUID());
        const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
        const fd = openPrivateSync(path, flags);
        files.push(path);
        try {
          tightenFile(fd);
          if (!privateFile(fstatSync(fd), this.#uid)) throw unavailable();
          writeFileSync(fd, value);
        } finally {
          closeSync(fd);
        }
        instructions.push(name + " = file " + JSON.stringify(path));
        this.#active.set(path, { expires, session: id });
      }
      for (const { value } of secrets) held.add(-1, value);
      this.#expire();
      return instructions.join("\n");
    } catch {
      for (const path of files) {
        this.#active.delete(path);
        unlinkSync(path);
      }
      throw unavailable();
    }
  }
}
