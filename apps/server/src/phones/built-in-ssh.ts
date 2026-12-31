import { BlockList, createServer, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { userInfo } from "node:os";
import {
  listedUserSchema,
  phoneSshPort,
  type HostKey,
  type ParsedParams,
} from "@whaleshark/protocol";
import ssh2, { type Connection, type ParsedKey } from "ssh2";
import { isSystemError } from "../exit.ts";
import type { MemberDoors } from "../hub/member-door.ts";
import { hubTakeLine } from "../hub/program.ts";
import type { KeyStore } from "./authorized-keys.ts";
import { publicKeyOf, type OwnLine } from "./key-lines.ts";
import { hostKey, privateFiles, privateGrants, type PrivateFiles } from "./private-keys.ts";
import { maxHubPrograms, maxLinkPrograms } from "./program.ts";
import { commandFor, commandStream, type SshHandlers } from "./ssh-command.ts";
import type { SshServer } from "./ssh.ts";

const loopback = "127.0.0.1";
const disconnectGraceMs = 2000;
const local = new BlockList();
local.addSubnet("127.0.0.0", 8);
local.addAddress("::1", "ipv6");
local.addAddress("::", "ipv6");
local.addAddress("0.0.0.0");

interface Listener {
  port: number;
  close(): Promise<void>;
}

type Listen = (
  port: number,
  accept: (socket: Socket) => void,
  failed: () => void,
) => Promise<Listener>;

const listen: Listen = async (port, accept, failed) => {
  const server = createServer((socket) => {
    socket.setNoDelay(true);
    accept(socket);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, loopback, () => {
      server.off("error", reject);
      resolve();
    });
  });
  server.on("error", failed);
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("No local SSH port");
  }
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

interface Options {
  dataDir: string;
  log: (line: string) => void;
  user?: string;
  port?: number;
  files?: PrivateFiles;
  listener?: Listen;
}

export function serverSsh(
  options: Options,
  enabled?: boolean,
  system: Pick<NodeJS.Process, "platform"> = process,
) {
  return (enabled ?? system.platform === "win32") ? new BuiltInSsh(options) : undefined;
}

type Permitted = (line: string, key: string) => boolean;

export class BuiltInSsh implements SshHandlers {
  readonly #options: Options;
  readonly #connections = new Map<Socket, { grant: OwnLine; revoke: () => void } | undefined>();
  readonly #running = new Map<string, number>();
  readonly keys: KeyStore;
  readonly user: string;
  readonly doors: MemberDoors = new Map();
  member?: Permitted;
  link?: Permitted;
  attach?: NonNullable<SshHandlers["attach"]>;
  take?: NonNullable<SshHandlers["take"]>;
  door: ParsedParams<"computers.door">["door"] = null;
  #starting: Promise<void> | undefined;
  #listener: Listener | undefined;
  #endpoint: SshServer | undefined;
  #publicKey: HostKey | undefined;

  constructor(options: Options) {
    this.#options = options;
    this.user =
      listedUserSchema.safeParse(options.user ?? userInfo().username).data ?? "whaleshark";
    this.keys = privateGrants(options.dataDir, options.files ?? privateFiles, () =>
      queueMicrotask(() => this.recheck()),
    );
  }

  get addresses() {
    const door = this.door;
    if (!this.endpoint || !door) return [];
    return door.addresses
      .filter((address) => {
        const family = isIP(address);
        return family && !local.check(address, family === 6 ? "ipv6" : "ipv4");
      })
      .map((address) => ({ address, port: door.port }));
  }

  get endpoint() {
    return this.#endpoint;
  }

  get publicKey() {
    return this.endpoint && this.#publicKey;
  }

  start(): Promise<void> {
    if (this.#listener) return Promise.resolve();
    this.#starting ??= this.#start().finally(() => {
      this.#starting = undefined;
    });
    return this.#starting;
  }

  async #start(): Promise<void> {
    const { dataDir, files, listener, log, port = phoneSshPort } = this.#options;
    let key: ParsedKey;
    try {
      key = hostKey(dataDir, files ?? privateFiles);
    } catch {
      log(
        "Built-in SSH is unavailable because the private host key could not be created, safely read or verified.",
      );
      return;
    }
    try {
      const server = await (listener ?? listen)(
        port,
        (socket) => this.#accept(socket, key),
        () => {
          log("Built-in SSH stopped because the listener failed.");
          void this.stop();
        },
      );
      this.#listener = server;
      this.#publicKey = { type: "ssh-ed25519", encoded: key.getPublicSSH().toString("base64") };
      this.#endpoint = {
        host: loopback,
        port: server.port,
        software: "Whaleshark",
        available: () => this.#listener === server,
      };
    } catch (error) {
      log(
        isSystemError(error) && error.code === "EADDRINUSE"
          ? `Built-in SSH is unavailable because port ${port} is already in use.`
          : `Built-in SSH is unavailable because it could not listen on ${loopback}:${port}.`,
      );
    }
  }

  async stop(): Promise<void> {
    if (this.#starting) await this.#starting;
    const server = this.#listener;
    this.#listener = undefined;
    this.#endpoint = undefined;
    for (const socket of this.#connections.keys()) socket.destroy();
    await server?.close();
  }

  recheck() {
    for (const connection of this.#connections.values())
      if (connection && !this.#allowed(connection.grant)) connection.revoke();
  }

  #lookup(key: string) {
    if (!this.endpoint) return;
    try {
      const { own } = this.keys.read();
      const matches = own.filter((line) => line.key === key);
      const [grant] = matches;
      if (
        !grant ||
        matches.length !== 1 ||
        own.some((line) => line !== grant && line.id === grant.id)
      )
        return;
      if (grant.kind === "phone") return grant;
      const check =
        grant.kind === "hub" ? this.member : grant.kind === "link" ? this.link : undefined;
      if (check?.(grant.id, publicKeyOf(key))) return grant;
    } catch {
      return;
    }
  }

  #allowed(grant: OwnLine) {
    const now = this.#lookup(grant.key);
    return now?.kind === grant.kind && now.id === grant.id;
  }

  #accept(socket: Socket, key: ParsedKey) {
    this.#connections.set(socket, undefined);
    socket.once("close", () => this.#connections.delete(socket));
    socket.on("error", () => socket.destroy());
    const ssh = new ssh2.Server({ hostKeys: [{ key }], ident: "Whaleshark" }, (client) =>
      this.#authenticate(socket, client),
    );
    ssh.on("error", () => socket.destroy());
    ssh.injectSocket(socket);
  }

  #authenticate(socket: Socket, client: Connection) {
    const active = new Set<Duplex>();
    const closeCommands = () => {
      for (const stream of active) stream.destroy();
    };
    socket.once("close", closeCommands);
    const revoke = () => {
      if (socket.destroyed || socket.writableEnded) return;
      closeCommands();
      client.end();
      const timer = setTimeout(() => socket.destroy(), disconnectGraceMs);
      timer.unref();
      socket.once("close", () => clearTimeout(timer));
    };
    client.on("error", () => socket.destroy());
    client.on("authentication", (ctx) => {
      const refuse = () => ctx.reject(["publickey"]);
      if (
        ctx.method !== "publickey" ||
        ctx.username !== this.user ||
        ctx.key.algo !== "ssh-ed25519"
      )
        return refuse();
      const grant = this.#lookup(ctx.key.data.toString("base64"));
      if (!grant) return refuse();
      // ssh2 answers an unsigned enquiry with PK_OK. Only accepting a signed request completes authentication.
      if (!ctx.signature && !ctx.blob) return ctx.accept();
      if (!ctx.signature || !ctx.blob) return refuse();
      const key = ssh2.utils.parseKey("ssh-ed25519 " + grant.key);
      if (key instanceof Error || key.verify(ctx.blob, ctx.signature) !== true) return refuse();
      this.#connections.set(socket, { grant, revoke });
      ctx.accept();
    });
    client.once("ready", () => {
      const grant = this.#connections.get(socket)?.grant;
      if (!grant) return socket.destroy();
      client.on("session", (accept) => {
        const session = accept();
        let invalid = false;
        const refuse = (_accept: unknown, reject: () => void) => {
          invalid = true;
          reject?.();
        };
        session.on("env", refuse);
        session.on("pty", refuse);
        session.on("exec", (open, reject, { command }) => {
          const allowed = () => !socket.destroyed && !socket.writableEnded && this.#allowed(grant);
          const run = commandFor(this, grant, command, allowed);
          if (invalid || !run || !allowed()) return reject?.();
          const stream = commandStream(open());
          active.add(stream);
          stream.once("close", () => active.delete(stream));
          const count = this.#running.get(grant.id) ?? 0;
          const limit =
            grant.kind === "hub"
              ? maxHubPrograms
              : grant.kind === "link"
                ? maxLinkPrograms
                : Infinity;
          if (count >= limit) return void stream.end(hubTakeLine("busy"));
          this.#running.set(grant.id, count + 1);
          stream.once("close", () => {
            const left = (this.#running.get(grant.id) ?? 1) - 1;
            if (left) this.#running.set(grant.id, left);
            else this.#running.delete(grant.id);
          });
          try {
            run(stream);
          } catch {
            stream.destroy();
          }
        });
      });
    });
  }
}
