import type { Socket } from "node:net";
import { Duplex, Transform } from "node:stream";
import { once } from "node:events";
import { Client, utils, type ClientChannel, type ConnectConfig, type ExecOptions } from "ssh2";
import { type BuiltInSsh, serverSsh } from "./built-in-ssh.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { getuid } from "node:process";
import { join } from "node:path";
import type { PairingChange, PairingCode, PairedPhone } from "@whaleshark/protocol";
import type { ChangeNotice } from "../notifications/changes.ts";
import type { Transfers } from "../connection.ts";
import type { Call } from "../methods.ts";
import { TestClock } from "../test-sessions.ts";
import type { Key } from "./code.ts";
import { Phones, type PhonesOptions } from "./phones.ts";
import type { Ssh } from "./ssh.ts";

export const hostKey: Key = {
  type: "ssh-ed25519",
  encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB",
};

export const phoneKey = (byte: number) => Buffer.alloc(32, byte).toString("base64");

export function fakeSsh(changes: Partial<Ssh> = {}): Ssh {
  return {
    find: async (port) => ({ host: "127.0.0.1", port: port ?? 22, software: "OpenSSH_10.0" }),
    scan: async () => [hostKey],
    reachable: async (port) => [{ address: "192.168.1.20", port, keys: [hostKey], tailnet: false }],
    accepts: async () => "accepted",
    expiry: async () => "20300101000000Z",
    ...changes,
  };
}

/** One connection to a server, with what it was sent. */
export class TestPeer {
  readonly transfers: Transfers = {
    open: () => false,
    close: () => {},
    write: () => {},
    unsentBytes: () => 0,
  };
  readonly changes: PairingChange[] = [];
  readonly answers: string[] = [];
  readonly events: { name: string; data: unknown }[] = [];
  readonly sendEvent: Call["sendEvent"] = (name, data) => {
    this.events.push({ name, data });
    if (name === "phones.pairing") this.changes.push((data as { change: PairingChange }).change);
    if (name === "phones.answered") this.answers.push((data as { answer: string }).answer);
    return true;
  };
}

/** Phones in a folder of a test, with a fake SSH server and a clock the test moves. */
export class PhonesWorld {
  readonly clock = new TestClock();
  readonly logs: string[] = [];
  readonly notices: ChangeNotice[] = [];
  readonly home: string;
  readonly keysPath: string;
  readonly #options: PhonesOptions;
  phones: Phones;

  constructor(root: string, options: Partial<PhonesOptions> = {}) {
    this.home = join(root, "home");
    const dataDir = join(root, "data");
    this.keysPath = join(this.home, ".ssh/authorized_keys");
    mkdirSync(join(this.home, ".ssh"), { recursive: true, mode: 0o700 });
    mkdirSync(dataDir, { recursive: true });
    this.#options = {
      home: this.home,
      uid: getuid!(),
      dataDir,
      program: () => ({ node: "/p/node", entry: "/p/main.js", dataDir: undefined }),
      clock: this.clock,
      log: (line) => this.logs.push(line),
      displayName: () => "studio",
      ssh: fakeSsh(),
      user: "sam",
      notify: (notice) => this.notices.push(notice),
      ...options,
    };
    this.phones = this.restart();
  }

  /** A server that starts after the last one ended without a word. */
  restart(changes: Partial<PhonesOptions> = {}): Phones {
    this.phones = new Phones({ ...this.#options, ...changes });
    this.phones.start();
    return this.phones;
  }

  write(text: string): void {
    writeFileSync(this.keysPath, text, { mode: 0o600 });
  }

  keys(): string {
    try {
      return readFileSync(this.keysPath, "utf8");
    } catch {
      return "";
    }
  }

  /** The id that the one-time key's command names. */
  onceId(): string {
    return / pair ([0-9a-f]{32})/.exec(this.keys())![1]!;
  }

  async code(app: TestPeer): Promise<PairingCode> {
    const made = await this.phones.pair({}, app);
    if (made.state !== "code") throw new Error(made.message);
    return made;
  }

  /** Lets a phone in, and gives its entry in the list. */
  async letIn(byte: number, name: string): Promise<PairedPhone> {
    const app = new TestPeer();
    const { pairing } = await this.code(app);
    this.phones.ask({ pairing: this.onceId(), key: phoneKey(byte), name }, new TestPeer());
    this.phones.answer({ pairing, letIn: true }, app);
    this.phones.cancel({ pairing }, app);
    return this.phones.list().phones.at(-1)!;
  }
}

export function deviceKey() {
  for (let i = 0; i < 10; i++) {
    const pair = utils.generateKeyPairSync("ed25519");
    const parsed = utils.parseKey(pair.private);
    if (!(parsed instanceof Error))
      return { privateKey: pair.private, key: parsed.getPublicSSH().toString("base64"), parsed };
  }
  throw new Error("Could not generate a device key");
}

export async function connectDevice(server: BuiltInSsh, options: ConnectConfig) {
  const client = new Client();
  client.on("error", () => {});
  const ready = once(client, "ready");
  client.connect({
    host: "127.0.0.1",
    port: server.endpoint!.port,
    username: server.user,
    hostVerifier: (key: Buffer) => key.toString("base64") === server.publicKey?.encoded,
    readyTimeout: 3000,
    ...options,
  });
  try {
    await ready;
    return client;
  } catch (error) {
    client.destroy();
    throw error;
  }
}

export function execute(client: Client, command: string, options: ExecOptions = {}) {
  return new Promise<ClientChannel>((resolve, reject) => {
    client.exec(command, options, (error, channel) => (error ? reject(error) : resolve(channel)));
  });
}

export function memorySsh(dataDir: string) {
  let accept: (socket: Socket) => void;
  const server = serverSsh(
    {
      dataDir,
      user: "sam",
      log: () => {},
      listener: async (port, open) => {
        accept = open;
        return { port, close: async () => {} };
      },
    },
    undefined,
    { platform: "win32" },
  )!;
  const connect = (options: ConnectConfig) => {
    const wire = () =>
      new Transform({
        transform(data: Buffer, _encoding, done) {
          setImmediate(() => done(null, data));
        },
      });
    const toServer = wire();
    const toClient = wire();
    const client = Duplex.from({ readable: toClient, writable: toServer });
    const peer = Duplex.from({ readable: toServer, writable: toClient });
    client.once("end", () => client.end());
    peer.once("end", () => peer.end());
    client.once("close", () => peer.destroy());
    peer.once("close", () => client.destroy());
    accept(Object.assign(peer, { destroySoon: () => peer.end() }) as unknown as Socket);
    return connectDevice(server, { ...options, sock: client });
  };
  return { server, connect };
}
