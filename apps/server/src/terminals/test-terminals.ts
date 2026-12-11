import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import {
  encodeHostMessage,
  HostReader,
  parseHostMessage,
  preamble,
  type HostMessage,
  type HostRequest,
  type HostTerminal,
} from "./host-protocol.ts";
import { hostEntryPath } from "./launch.ts";

const testHostEntryPath = fileURLToPath(new URL("./test-host-entry.ts", import.meta.url));

/**
 * The pids of the processes whose environment or command line holds `marker`, such as a test's
 * temporary folder.
 */
export function processesWith(marker: string): number[] {
  const pids: number[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const environ = readFileSync(`/proc/${entry}/environ`, "latin1");
      const command = readFileSync(`/proc/${entry}/cmdline`, "latin1");
      if (environ.includes(marker) || command.includes(marker)) pids.push(Number(entry));
    } catch {
      // Gone, or not ours.
    }
  }
  return pids;
}

/** Kills every process whose environment holds `marker`, and returns how many there were. */
export function killProcessesWith(marker: string): number {
  const pids = processesWith(marker);
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone already.
    }
  }
  return pids.length;
}

export async function until<T>(
  check: () => T | undefined | false,
  what: string,
  timeoutMs = 10_000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Starts a terminal host on a data folder, as the server starts one but attached to the test. */
export function startHost(dataDir: string, env: NodeJS.ProcessEnv, version?: number): ChildProcess {
  const args =
    version === undefined
      ? ["--disable-sigusr1", hostEntryPath, "--data", dataDir]
      : ["--disable-sigusr1", testHostEntryPath, String(version), "--data", dataDir];
  const child = spawn(process.execPath, args, { env, stdio: "ignore", detached: true });
  child.unref();
  return child;
}

type Reply = Extract<HostMessage, { type: "reply" }>;

/** A test's side of the host's socket, speaking the host's messages. */
export class HostClient {
  readonly socket: Socket;
  readonly messages: HostMessage[] = [];
  readonly output = new Map<number, Buffer[]>();
  /** Terminals whose output this client does not acknowledge. */
  readonly withheld = new Set<number>();
  #reader = new HostReader();
  #nextId = 1;
  #closed = false;

  private constructor(socket: Socket) {
    this.socket = socket;
    socket.on("error", () => {});
    socket.once("close", () => (this.#closed = true));
    socket.on("data", (chunk: Buffer) => {
      this.#reader.push(chunk);
      for (let read = this.#reader.next(); read; read = this.#reader.next()) {
        if (read.kind === "error") throw new Error(read.problem);
        if (read.kind === "output") {
          const chunks = this.output.get(read.number) ?? [];
          chunks.push(Buffer.from(read.data));
          this.output.set(read.number, chunks);
          if (!this.withheld.has(read.number)) {
            this.send({ type: "ack", number: read.number, bytes: read.data.length });
          }
          continue;
        }
        const message = parseHostMessage(read.value);
        if (message === undefined) throw new Error("The host sent an invalid message");
        this.messages.push(message);
      }
    });
  }

  /**
   * Connects once the host answers with its hello, and sends this side's. A connection the host
   * closes at once, while it still serves an earlier one, is tried again.
   */
  static async connect(path: string, version = 1): Promise<HostClient> {
    const start = Date.now();
    for (;;) {
      const client = new HostClient(await connectWhenListening(path));
      client.socket.write(preamble);
      client.send({ type: "hello", hostProtocol: version });
      await until(
        () => client.messages.some((message) => message.type === "hello") || client.closed,
        "the host's hello",
      );
      if (!client.closed) return client;
      if (Date.now() - start > 10_000) throw new Error("The host closed every connection");
    }
  }

  get closed(): boolean {
    return this.#closed;
  }

  send(message: Parameters<typeof encodeHostMessage>[0]): void {
    if (!this.socket.destroyed) this.socket.write(encodeHostMessage(message));
  }

  hello(): Promise<Extract<HostMessage, { type: "hello" }>> {
    return until(
      () =>
        this.messages.find(
          (message): message is Extract<HostMessage, { type: "hello" }> => message.type === "hello",
        ),
      "the host's hello",
    );
  }

  async request(request: HostRequest): Promise<Reply> {
    const id = this.#nextId++;
    this.send({ type: "request", id, ...request });
    return until(
      () =>
        this.messages.find(
          (message): message is Reply => message.type === "reply" && message.id === id,
        ),
      `the reply to ${request.op}`,
    );
  }

  async result<T = Record<string, unknown>>(request: HostRequest): Promise<T> {
    const reply = await this.request(request);
    if ("error" in reply) throw new Error(`${request.op} failed: ${reply.error.code}`);
    return reply.result as T;
  }

  text(number: number): string {
    return Buffer.concat(this.output.get(number) ?? []).toString("utf8");
  }

  received(number: number): number {
    return (this.output.get(number) ?? []).reduce((total, chunk) => total + chunk.length, 0);
  }

  async waitForText(number: number, text: string, timeoutMs = 10_000): Promise<void> {
    await until(
      () => this.text(number).includes(text),
      `the text ${JSON.stringify(text)}`,
      timeoutMs,
    );
  }

  waitForChange(match: (terminal: HostTerminal) => boolean): Promise<HostTerminal> {
    return until(
      () =>
        this.messages.flatMap((message) =>
          message.type === "changed" && match(message.terminal) ? [message.terminal] : [],
        )[0],
      "a change",
    );
  }

  close(): void {
    this.socket.destroy();
  }
}

async function connectWhenListening(path: string): Promise<Socket> {
  const start = Date.now();
  for (;;) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = connect(path);
        socket.once("connect", () => resolve(socket));
        socket.once("error", reject);
      });
    } catch (error) {
      if (Date.now() - start > 10_000) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

/** Whether a process runs: it exists and is not a zombie waiting for its parent. */
export function isAlive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return false;
  }
}
