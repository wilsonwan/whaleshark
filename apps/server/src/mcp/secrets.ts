import {
  fileMode,
  windowsFiles,
  requireDescriptors,
  hasDescriptors,
  privateFile,
  privateFolder,
  tightenFile,
  tightenFolder,
} from "../private-files.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  readSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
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
import {
  bearerSchema,
  manualSchema,
  currentSchema,
  parseObject,
  type Binding,
  type Client,
  type SignIn,
  type Tokens,
} from "./oauth-data.ts";
import type { Http } from "./http.ts";
import { makePrivateFolder } from "../dictation/private-folder.ts";
import { MethodError } from "../method-error.ts";

type Transport = McpDefinition["transport"];
export function credentials(transport: Transport) {
  return transport.kind === "command"
    ? { kind: "env" as const, names: transport.secretEnv }
    : { kind: "header" as const, names: transport.secretHeaders };
}

export function oauth(transport: Transport): transport is Http {
  return transport.kind === "http" && transport.auth === "oauth";
}

export function sameClient(old: Transport, next: Transport) {
  return oauth(old) && oauth(next) && old.clientId === next.clientId && old.url === next.url;
}

function fingerprint(id: string, transport: Http, secret: string) {
  return createHash("sha256")
    .update(JSON.stringify([id, transport.url, transport.clientId, secret]))
    .digest("base64url");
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
  throw new MethodError(errorCode.invalidParams, mcpPlace.refusal);
}

export { privateFile };

export function shortCredential(value: string) {
  let count = 0;
  for (const _ of value) if (++count === minSecretLength) return false;
  return true;
}

export interface SecretsPlace {
  /** The folders under the data folder that hold one folder per owner. */
  root: readonly string[];
  retired?: readonly string[];
  /** The error message when a folder or file is not private. It names no value. */
  refusal: string;
}

const mcpPlace: SecretsPlace = {
  root: ["mcp", "secrets"],
  refusal: "Cannot use the private MCP credential file.",
};

export class Secrets {
  #dataDir: string;
  #uid: number | undefined;
  #log: (line: string) => void;
  #place: SecretsPlace;

  constructor(
    dataDir: string,
    uid: number | undefined,
    log: (line: string) => void = () => {},
    place: SecretsPlace = mcpPlace,
  ) {
    this.#log = log;
    this.#dataDir = dataDir;
    this.#uid = uid;
    this.#place = place;
  }

  #unsafe(): never {
    throw new MethodError(errorCode.invalidParams, this.#place.refusal);
  }

  #folder(id: string | undefined, create: boolean, root = this.#place.root) {
    if (this.#uid === undefined || windowsFiles()) this.#unsafe();
    let path = this.#dataDir;
    for (const part of [...root, id]) {
      if (part === undefined) break;
      path = join(path, part);
      if (create) makePrivateFolder(path);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return;
      if (!privateFolder(stat, this.#uid)) this.#unsafe();
    }
    return path;
  }

  /** The saved value, or undefined when it is missing, not private or not a valid value. */
  value(id: string, kind: string, name: string) {
    return this.#read(id, kind, name);
  }

  #read(id: string, kind: string, name: string) {
    if (this.#uid === undefined || windowsFiles()) return;
    const opened: number[] = [];
    try {
      requireDescriptors();
      let folder = this.#dataDir;
      const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
      for (const part of [...this.#place.root, id]) {
        const fd = openSync(join(folder, part), flags | constants.O_DIRECTORY);
        opened.push(fd);
        const stat = fstatSync(fd);
        if (!privateFolder(stat, this.#uid)) return;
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

  /** The values and tokens that can be read, also when others cannot. */
  all(id: string, transport: Transport): string[] {
    const { kind, names } = credentials(transport);
    const current = this.current(id, transport);
    const found = names.map((name) => this.#read(id, kind, name));
    return [...found, current?.access, current?.refreshToken].filter(
      (value) => value !== undefined,
    );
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
    const listed = marked(transport, (name) => this.#read(id, kind, name) !== undefined);
    if (listed.kind === "http" && oauth(transport) && transport.clientId)
      listed.clientSecretSet = this.#hasManual(id, transport);
    return listed;
  }

  retired(id: string) {
    if (!this.#place.retired) return [];
    const folder = this.#folder(id, false, this.#place.retired);
    if (!folder) return [];
    return readdirSync(folder).flatMap((file) => {
      const parts = /^([a-f0-9-]{36})-([A-Za-z_][A-Za-z0-9_]{0,127})$/.exec(file);
      return parts && privateFile(lstatSync(join(folder, file)), this.#uid)
        ? [{ id: parts[1]!, name: parts[2]! }]
        : [];
    });
  }

  restore(id: string, token: string, name: string) {
    if (!this.#place.retired) this.#unsafe();
    const folder = this.#folder(id, false, this.#place.retired);
    if (!folder) this.#unsafe();
    const source = join(folder, token + "-" + name);
    const target = join(this.#folder(id, true)!, "env-" + name);
    if (!privateFile(lstatSync(source), this.#uid) || lstatSync(target, { throwIfNoEntry: false }))
      this.#unsafe();
    renameSync(source, target);
    return () => renameSync(target, source);
  }

  #retire(id: string, path: string, file: string) {
    if (!this.#place.retired || !/^env-[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(file)) return;
    const old = lstatSync(path, { throwIfNoEntry: false });
    if (!old) return;
    if (!privateFile(old, this.#uid)) this.#unsafe();
    const retired = join(
      this.#folder(id, true, this.#place.retired)!,
      randomUUID() + "-" + file.slice(4),
    );
    renameSync(path, retired);
    return () => renameSync(retired, path);
  }

  set(id: string, kind: string, name: string, value: string | null) {
    const folder = this.#folder(id, value !== null);
    if (!folder) return;
    const path = join(folder, kind + "-" + name);
    if (value === null) {
      if (!this.#retire(id, path, kind + "-" + name)) rmSync(path, { force: true });
      return;
    }
    if (!mcpSecretSchema.safeParse(value).success) this.#unsafe();
    const old = lstatSync(path, { throwIfNoEntry: false });
    if (old && !privateFile(old, this.#uid)) this.#unsafe();
    const temp = join(folder, randomUUID());
    const fd = openSync(temp, "wx", fileMode(temp));
    try {
      try {
        tightenFile(fd);
        if (!privateFile(fstatSync(fd), this.#uid)) this.#unsafe();
        writeFileSync(fd, value);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const undo = this.#retire(id, path, kind + "-" + name);
      try {
        renameSync(temp, path);
      } catch (error) {
        undo?.();
        throw error;
      }
    } finally {
      rmSync(temp, { force: true });
    }
  }

  #hasManual(id: string, transport: Http) {
    try {
      return !!this.manual(id, transport).clientSecret;
    } catch {
      return false;
    }
  }

  manual(id: string, transport: Http): { clientSecret?: string; binding?: Binding } {
    if (!transport.clientId) return {};
    const folder = this.#folder(id, false);
    if (!folder) return {};
    if (
      !lstatSync(join(folder, "oauth-clientSecret"), { throwIfNoEntry: false }) &&
      !lstatSync(join(folder, "oauth-binding"), { throwIfNoEntry: false })
    )
      return {};
    try {
      const clientSecret = this.#read(id, "oauth", "clientSecret");
      const record = manualSchema.parse(parseObject(this.#read(id, "oauth", "binding")!));
      if (!clientSecret || record.fingerprint !== fingerprint(id, transport, clientSecret))
        unsafe();
      return { clientSecret, binding: record.binding };
    } catch {
      throw new MethodError(
        errorCode.invalidParams,
        "Cannot verify the MCP client binding. Enter the client secret again.",
      );
    }
  }

  bind(id: string, transport: Http, secret: string, binding?: Binding) {
    this.set(
      id,
      "oauth",
      "binding",
      JSON.stringify({ fingerprint: fingerprint(id, transport, secret), binding }),
    );
  }

  current(id: string, transport: Transport): SignIn | undefined {
    if (!oauth(transport) || !transport.url.startsWith("https:")) return;
    const raw = this.#read(id, "oauth", "current");
    if (!raw) return;
    try {
      const data = currentSchema.parse(parseObject(raw));
      const {
        generation,
        server,
        url,
        resource,
        issuer,
        tokenEndpoint,
        clientId,
        auth,
        expires,
        dynamic,
        untested,
      } = data;
      const target = new URL(transport.url);
      target.hash = "";
      if (
        server !== id ||
        transport.url !== url ||
        (resource !== target.href && resource !== target.origin) ||
        (dynamic ? transport.clientId !== undefined : transport.clientId !== clientId) ||
        data.secret !== (dynamic && auth !== "none")
      )
        return;
      const access = this.#read(id, "oauth", "access-" + generation);
      if (!access || !bearerSchema.safeParse(access).success) return;
      const refreshToken = data.refresh
        ? this.#read(id, "oauth", "refresh-" + generation)
        : undefined;
      if (data.refresh && !refreshToken) return;
      const manual = this.manual(id, transport);
      const clientSecret = data.secret
        ? this.#read(id, "oauth", "secret-" + generation)
        : manual.clientSecret;
      if (
        !!clientSecret !== (auth !== "none") ||
        (manual.clientSecret &&
          (manual.binding?.issuer !== issuer || manual.binding.tokenEndpoint !== tokenEndpoint))
      )
        return;
      return {
        generation,
        resource,
        issuer,
        tokenEndpoint,
        clientId,
        auth,
        expires,
        dynamic,
        untested,
        access,
        refreshToken,
        clientSecret,
      };
    } catch {
      return;
    }
  }

  publish(id: string, transport: Http, client: Client, tokens: Tokens, untested: boolean) {
    const generation = randomUUID();
    const { issuer, tokenEndpoint, resource, clientId, auth, dynamic, clientSecret } = client;
    const { access, refreshToken, expires } = tokens;
    const current = currentSchema.parse({
      generation,
      server: id,
      url: transport.url,
      issuer,
      tokenEndpoint,
      resource,
      clientId,
      auth,
      dynamic,
      expires,
      untested,
      refresh: !!refreshToken,
      secret: dynamic && !!clientSecret,
    });
    try {
      this.set(id, "oauth", "access-" + generation, bearerSchema.parse(access));
      if (refreshToken) this.set(id, "oauth", "refresh-" + generation, refreshToken);
      if (dynamic && clientSecret) this.set(id, "oauth", "secret-" + generation, clientSecret);
      this.set(id, "oauth", "current", JSON.stringify(current));
    } finally {
      this.pruneServer(id, transport);
    }
    return generation;
  }

  accepted(id: string, generation: string) {
    const current = currentSchema.parse(parseObject(this.#read(id, "oauth", "current")!));
    if (current.generation === generation && current.untested)
      this.set(id, "oauth", "current", JSON.stringify({ ...current, untested: false }));
  }

  retire(id: string) {
    this.set(id, "oauth", "current", null);
  }

  replaceClient(id: string, transport: Http, value: string | null) {
    this.retire(id);
    this.set(id, "oauth", "clientSecret", value);
    if (value === null) this.set(id, "oauth", "binding", null);
    else this.bind(id, transport, value);
  }

  checkChange(id: string, old: Transport, next: Transport) {
    const folder = this.#folder(id, false);
    if (!folder) return;
    if (!sameClient(old, next)) {
      for (const file of ["oauth-current", "oauth-binding", "oauth-clientSecret"]) {
        const stat = lstatSync(join(folder, file), { throwIfNoEntry: false });
        if (
          stat &&
          (stat.isDirectory() || !oauth(old) || (file !== "oauth-current" && !old.clientId))
        )
          unsafe();
      }
      if (oauth(next) && this.current(id, next)) unsafe();
    }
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
    if (windowsFiles()) return;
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

  pruneServer(
    id: string,
    transport?: Transport,
    { previous, expired }: { previous?: Transport; expired?: string } = {},
  ) {
    if (windowsFiles()) return;
    try {
      if (!transport) return this.remove(id);
      const folder = this.#folder(id, false);
      if (!folder) return;
      const kept = filenames(transport);
      const sameOAuth = oauth(transport) && (!previous || sameClient(previous, transport));
      const unreadableOAuth = sameOAuth && !hasDescriptors();
      if (sameOAuth && !unreadableOAuth) {
        if (this.#hasManual(id, transport)) {
          kept.add("oauth-clientSecret");
          kept.add("oauth-binding");
        }
        const current = this.current(id, transport);
        if (current && current.generation !== expired) {
          kept.add("oauth-current");
          kept.add("oauth-access-" + current.generation);
          if (current.refreshToken) kept.add("oauth-refresh-" + current.generation);
          if (current.dynamic && current.clientSecret)
            kept.add("oauth-secret-" + current.generation);
        }
      }
      for (const file of readdirSync(folder)) {
        if (kept.has(file) || (unreadableOAuth && file.startsWith("oauth-"))) continue;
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

  checkRemoval(id: string) {
    this.#folder(id, false);
  }

  /** Moves the private folder with the command. Call the return value if removal fails. */
  archiveCommand(id: string, settings: string) {
    const folder = this.#folder(id, false);
    const root = this.#folder(undefined, true, ["mcp", "removed"])!;
    const path = mkdtempSync(join(root, id + "-"));
    const secrets = join(path, "secrets");
    try {
      tightenFolder(path);
      const file = join(path, "server.json");
      writeFileSync(file, settings, { flag: "wx", mode: fileMode(file), flush: true });
      tightenFile(file);
      if (folder) renameSync(folder, secrets);
    } catch {
      rmSync(path, { recursive: true });
      this.#unsafe();
    }
    return () => {
      if (folder) renameSync(secrets, folder);
      rmSync(path, { recursive: true });
    };
  }

  remove(id: string) {
    const folder = this.#folder(id, false);
    if (folder && this.#place.retired)
      for (const file of readdirSync(folder)) this.#retire(id, join(folder, file), file);
    if (folder) rmSync(folder, { recursive: true });
  }

  /**
    Withdraws unlisted values, keeping retired copies where configured. Only folders whose names
    `owner` accepts are touched.
  */
  retain(kept: ReadonlyMap<string, ReadonlySet<string>>, owner: (name: string) => boolean) {
    if (windowsFiles()) return;
    try {
      const root = this.#folder(undefined, false);
      if (!root) return;
      for (const id of readdirSync(root)) {
        if (!owner(id)) continue;
        const files = kept.get(id);
        if (!files?.size) {
          this.remove(id);
          continue;
        }
        const folder = this.#folder(id, false);
        if (!folder) continue;
        for (const file of readdirSync(folder))
          if (!files.has(file) && !this.#retire(id, join(folder, file), file))
            rmSync(join(folder, file), { force: true });
      }
    } catch {
      this.#log("Cannot clean up a private credential folder.");
    }
  }
}
