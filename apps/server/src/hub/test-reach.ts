import {
  connectLocalServer,
  localSystem,
} from "../../../../packages/local-server/src/local-server.ts";
import { EventEmitter, once } from "node:events";
import { mkdirSync } from "node:fs";
import { connect as connectNet, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  ClientConnection,
  encodeStreamControl,
  FrameDecoder,
  ForwardStreams,
  decodeStreamFrame,
  preamble,
  type EventName,
  type ForwardEndpoint,
  type HubState,
  type StreamFrame,
} from "@whaleshark/protocol";
import { expect } from "vite-plus/test";
import { Directory } from "../directory.ts";
import type { Call } from "../methods.ts";
import type { Endpoint, Ssh } from "../phones/ssh.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import type { startSsh } from "./courier.ts";
import { Hub } from "./index.ts";
import { hubTakeLine, memberGreeting, reachSocketName } from "./program.ts";

export const [hubId, lampId, deskId, strangerId] = ["1", "2", "3", "4"].map(
  (digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`,
) as [string, string, string, string];

const hostKeys = [{ type: "ssh-ed25519", encoded: "AAAA" }];
export const way = { user: "sam", addresses: [{ address: "192.0.2.1", port: 22 }], hostKeys };
const takesAll: Partial<Ssh> = {
  find: async () => ({ host: "127.0.0.1", port: 22, software: "OpenSSH_10.0" }),
  scan: async () => [{ type: "ssh-ed25519", encoded: "AAAA" }],
  reachable: async () => [{ address: "192.0.2.1", port: 22, keys: [], tailnet: false }],
  accepts: async () => "accepted",
};

/** Stands in for `ssh` that runs `hub-take` on the hub. It leads to the socket there. */
export class StandInSsh extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  #socket: Socket | undefined;
  #isOver = false;

  /** Without a path the hub is out of reach. */
  constructor(
    path: string | undefined,
    line: string | undefined,
    signal?: AbortSignal,
    says?: string,
  ) {
    super();
    signal?.addEventListener("abort", () => this.kill(), { once: true });
    if (path === undefined) {
      if (says !== undefined) this.stderr.write(says);
      setImmediate(() => this.#end());
      return;
    }
    const socket = connectNet(path);
    this.#socket = socket;
    let isThere = false;
    socket.on("error", () => {
      if (!isThere) this.stdout.write(hubTakeLine("not-running"));
    });
    socket.once("connect", () => {
      isThere = true;
      this.stdout.write(hubTakeLine("open"));
      socket.write(memberGreeting(line ?? "0".repeat(32)));
      this.stdin.pipe(socket);
      socket.pipe(this.stdout, { end: false });
    });
    socket.once("close", () => setImmediate(() => this.#end()));
  }

  kill(): void {
    this.#socket?.destroy();
    this.#end();
  }

  #end(): void {
    if (this.#isOver) return;
    this.#isOver = true;
    this.emit("close", 255);
  }
}

/** Computers of one person, each with a real `Hub`, and a stand-in for the way between them. */
export class ReachWorld {
  readonly clock = new TestClock();
  readonly #root: string;
  readonly #ends: (() => unknown)[] = [];
  /** Set while no computer reaches the hub. */
  isHubAway = false;
  /** The addresses at which another computer answers. */
  readonly strangers = new Set<string>();
  /** How many times a computer called the hub. */
  calls = 0;
  readonly #lines = new Map<string, string>();

  constructor(root: string) {
    this.#root = root;
  }

  async end(): Promise<void> {
    for (const end of this.#ends.splice(0).reverse()) await end();
  }

  get hubSocket(): string {
    return join(this.#root, hubId.slice(0, 1), reachSocketName);
  }

  lineOf(id: string): string {
    return this.#lines.get(id)!;
  }

  computer(id: string, server: Endpoint | undefined, db = memoryDatabase()) {
    const dataDir = join(this.#root, id.slice(0, 1));
    const home = join(dataDir, "home");
    mkdirSync(home, { recursive: true });
    const settings = new Map<string, unknown>();
    const kept = new Map<string, () => void>();
    const log: string[] = [];
    const events: { name: EventName; data: unknown }[] = [];
    const call = {
      sendEvent: (name: EventName, data: unknown) => events.push({ name, data }),
      subscribe: () => {},
    } as unknown as Call;
    const state = { server, network: "home" };
    const { clock } = this;
    const hub = new Hub({
      id,
      db,
      dataDir,
      uid: process.getuid!(),
      directory: new Directory(),
      clock,
      log: (line) => log.push(line),
      saved: {
        kept: () => undefined,
        value: (name) => settings.get(name),
        onKept: (name, listener) => void kept.set(name, listener),
      },
      shown: () => ({ icon: "laptop" }),
      displayName: () => id.slice(0, 1),
      automationName: () => undefined,
      account: {
        home,
        user: "sam",
        program: () => ({ node: "/node", entry: "/main.js", dataDir }),
        ssh: takesAll as Ssh,
      },
      notify: () => {},
      inWsl: false,
      deliver: async () => "taken",
    });
    const start = ((_folder, _user, { address }, _word, options) => {
      this.calls++;
      const isStranger = this.strangers.has(address);
      const path = this.isHubAway || isStranger ? undefined : this.hubSocket;
      const says = isStranger ? "Host key verification failed.\n" : undefined;
      return new StandInSsh(path, this.#lines.get(id), options?.signal, says) as never;
    }) satisfies typeof startSsh;
    const serverChanged = hub.serveReach({
      sshServer: async () => state.server,
      network: () => state.network,
      random: () => 0.5,
      start,
    });
    hub.start();
    this.#ends.push(() => hub.stop());
    return {
      hub,
      db,
      log,
      state,
      serverChanged,
      set(name: string, value: unknown) {
        settings.set(name, value);
        kept.get(name)?.();
      },
      call: (method: keyof Hub["handlers"], params: object): unknown =>
        hub.handlers[method](params as never, call),
      shown: () => hub.handlers["hub.subscribe"]({}, call) as HubState,
    };
  }

  /** The hub, with the computers that joined it. All of them may be reached through it. */
  async hubWith(...members: { id: string; server: Endpoint | undefined }[]) {
    const kiln = this.computer(hubId, undefined);
    kiln.set("hub.computer", hubId);
    kiln.call("hub.reach", { hub: hubId, on: true });
    const joined: ReturnType<ReachWorld["computer"]>[] = [];
    for (const { id, server } of members) {
      const one = this.computer(id, server);
      one.set("hub.computer", hubId);
      const { key } = (await one.call("hub.key", { hub: hubId })) as { key: string };
      await this.admit(kiln, id, key);
      one.call("hub.join", { hub: hubId, ...way });
      one.call("hub.reach", { hub: hubId, on: true });
      joined.push(one);
    }
    await this.until(() => kiln.shown().reach!.computers.length === members.length);
    return { kiln, joined };
  }

  async admit(kiln: ReturnType<ReachWorld["computer"]>, id: string, key: string): Promise<void> {
    await kiln.call("hub.admit", { computer: id, name: "Lamp", key, again: true });
    const row = kiln.db.prepare("SELECT line FROM hub_members WHERE computer = ?").get(id);
    this.#lines.set(id, String(row!.line));
  }

  /** Lets sockets work, and runs only timers that are due now. */
  async until(isTrue: () => boolean): Promise<void> {
    await expect
      .poll(
        () => {
          this.clock.advance(0);
          return isTrue();
        },
        { interval: 2, timeout: 5000 },
      )
      .toBe(true);
  }

  /** Lets time pass slowly enough that questions over the lines are answered. */
  async pass(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 5000) {
      this.clock.advance(Math.min(left, 5000));
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  }

  /** A connection of a device to the hub, as far as its streams go. */
  device(hub: Hub) {
    const sides: ForwardStreams[] = [];
    const deliver = (to: 0 | 1) => {
      const decoder = new FrameDecoder();
      decoder.push(preamble);
      return (bytes: Uint8Array) =>
        setImmediate(() => {
          decoder.push(bytes);
          for (let next = decoder.next(); next && "frame" in next; next = decoder.next())
            sides[to]!.receive(decodeStreamFrame(next.frame)!);
        });
    };
    const carrier = (to: 0 | 1, pass = deliver(to)) => ({
      write: (bytes: Uint8Array) => {
        const from = sides[1 - to]!;
        from.written(bytes.length);
        pass(bytes);
        setImmediate(() => from.drained());
      },
      unsentBytes: () => 0,
      schedule: (work: () => void) => setImmediate(work),
      cut: () => {},
    });
    sides.push(new ForwardStreams(carrier(1)));
    sides.push(
      new ForwardStreams({
        ...carrier(0),
        onOpen: (open, request) => {
          if (open.type === "open-computer") hub.connect(open.computer, request);
        },
      }),
    );
    return {
      open: (computer: string, isReading = true) =>
        new DeviceStream(sides[0]!, computer, isReading),
      leave: () => sides.forEach((side) => side.close()),
    };
  }

  /** A server that greets with its name and sends back what it gets, in the place of `sshd`. */
  async echo(name: string) {
    const sockets = new Set<Socket>();
    let taken = 0;
    const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
      taken++;
      sockets.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => sockets.delete(socket));
      socket.write(`${name}\n`);
      socket.pipe(socket);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const stop = () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(resolve));
    };
    this.#ends.push(stop);
    const { port } = server.address() as { port: number };
    return {
      endpoint: { host: "127.0.0.1", port },
      sockets,
      stop,
      taken: () => taken,
    };
  }

  /** What a computer could send if it did not run Whaleshark: bytes of its own choice. */
  async caller(line: string) {
    const socket = connectNet(this.hubSocket);
    this.#ends.push(() => socket.destroy());
    const got: Buffer[] = [];
    let isClosed = false;
    socket.on("error", () => {});
    socket.on("data", (chunk: Buffer) => got.push(chunk));
    socket.once("close", () => (isClosed = true));
    await once(socket, "connect");
    socket.write(memberGreeting(line));
    const frames = (): (StreamFrame | string)[] => {
      const decoder = new FrameDecoder();
      decoder.push(Buffer.concat(got));
      const read: (StreamFrame | string)[] = [];
      for (let next = decoder.next(); next && "frame" in next; next = decoder.next())
        read.push(
          next.frame.kind === 1
            ? Buffer.from(next.frame.body).toString()
            : decodeStreamFrame(next.frame)!,
        );
      return read;
    };
    return {
      socket,
      frames,
      bytes: () => Buffer.concat(got),
      isClosed: () => isClosed,
      say: (...pieces: (string | Uint8Array)[]) => {
        for (const piece of pieces) socket.write(piece);
      },
      result: (stream: number) =>
        socket.write(encodeStreamControl({ type: "result", stream, code: "ok" })),
    };
  }
}

/** What a device holds of one stream. */
export class DeviceStream {
  readonly result: Promise<string>;
  readonly reset: () => void;
  got = Buffer.alloc(0);
  isEnded = false;
  isGone = false;
  bytes = 0;
  #given: (Uint8Array | null)[] = [];
  #reader: { limit: number; done: (data: Uint8Array | null) => void } | undefined;

  constructor(streams: ForwardStreams, computer: string, isReading: boolean) {
    const endpoint: ForwardEndpoint = {
      readSize: 16 * 1024,
      read: (limit, done) => {
        this.#reader = { limit, done };
        this.#move();
      },
      write: (data, done) => {
        this.bytes += data.length;
        if (this.bytes < 1024 * 1024) this.got = Buffer.concat([this.got, data]);
        if (isReading) done();
      },
      end: (done) => {
        this.isEnded = true;
        done();
      },
      destroy: () => (this.isGone = true),
    };
    const handle = streams.open({ type: "open-computer", computer }, endpoint);
    this.result = handle.result;
    this.reset = () => handle.reset();
  }

  send(data: Uint8Array | string): void {
    this.#given.push(Buffer.from(data as Uint8Array));
    this.#move();
  }

  end(): void {
    this.#given.push(null);
    this.#move();
  }

  get text(): string {
    return this.got.toString();
  }

  #move(): void {
    const reader = this.#reader;
    const next = this.#given[0];
    if (!reader || next === undefined) return;
    this.#reader = undefined;
    if (next === null || next.length <= reader.limit) this.#given.shift();
    else this.#given[0] = next.subarray(reader.limit);
    reader.done(next && next.subarray(0, reader.limit));
  }
}

const pipeProgram =
  "const s=require('node:net').connect(process.argv[1]);process.stdin.pipe(s).pipe(process.stdout)";

/** Lets the real `ssh` of a device reach a computer through a connection to the hub's server. */
export async function throughHub(path: string, hubServer: string, computer: string) {
  const codes: string[] = [];
  const line = await connectLocalServer(hubServer, localSystem(process.platform));
  const client = new ClientConnection({
    app: { name: "test-device", version: "1.0.0" },
    write: (bytes) => line.write(bytes),
    close: () => line.end(),
    unsentBytes: () => line.writableLength,
    portForwardStreams: { schedule: (work) => void setImmediate(work) },
    onEvent: () => {},
    onEnd: () => {},
  });
  line.on("error", () => {});
  line.on("data", (chunk: Buffer) => client.receive(chunk));
  line.on("drain", () => client.drained());
  line.once("close", () => client.streamClosed());
  client.open();
  await client.ready;
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const handle = client.openComputer(
      computer,
      socketEndpoint(socket, () => handle.reset()),
    );
    void handle.result.then((code) => codes.push(code));
  });
  server.listen(path);
  await once(server, "listening");
  const command = `'${process.execPath}' -e "${pipeProgram}" '${path}'`;
  return {
    codes,
    args: ["-o", `ProxyCommand=${command}`],
    close: () => {
      server.close();
      line.destroy();
    },
  };
}

function socketEndpoint(socket: Socket, failed: () => void): ForwardEndpoint {
  socket.on("error", failed);
  socket.pause();
  return {
    readSize: 16 * 1024,
    read: (limit, done) => {
      const look = () => {
        const chunk = socket.read(Math.min(limit, socket.readableLength)) as Buffer | null;
        if (!chunk?.length && !socket.readableEnded) return;
        socket.off("readable", look).off("end", look);
        done(chunk?.length ? chunk : null);
      };
      socket.on("readable", look).on("end", look);
      look();
    },
    write: (data, done) => void socket.write(data, () => done()),
    end: (done) => void socket.end(done),
    destroy: () => void socket.destroy(),
  };
}
