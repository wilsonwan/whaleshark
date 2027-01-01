import { tightenFile, withPrivateFiles } from "../private-files.ts";
import { prepareDataDir } from "../data-dir.ts";
import {
  localSystem,
  type LocalSystem,
} from "../../../../packages/local-server/src/local-server.ts";
import { listenHostPipe, windowsHostFolder } from "./host-endpoint.ts";
import { bestEffort } from "../best-effort.ts";
import { randomBytes } from "node:crypto";
import { lstatSync, unlinkSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  errorCode,
  maxTerminals,
  maxTerminalsPerTarget,
  type Terminal,
} from "@whaleshark/protocol";
import { isSystemError } from "../exit.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import { MethodError } from "../method-error.ts";
import { programs, type Programs } from "../program.ts";
import { hostLogger } from "./host-log.ts";
import { HostedTerminal, scrollbackLines } from "./hosted-terminal.ts";
import {
  encodeHostMessage,
  encodeOutput,
  hostProtocol,
  maxJobsPerSession,
  HostReader,
  parseServerMessage,
  preamble,
  terminalLaunchVariable,
  terminalVariable,
  terminalsLogName,
  terminalsSocketName,
  type HostError,
  type HostMessage,
  type HostRequest,
  type HostTerminal,
} from "./host-protocol.ts";

/** How long a host with no running terminal waits before it exits. */
export const idleExitMs = 60_000;

export interface HostOptions {
  system?: Programs;
  local?: LocalSystem;
  dataDir: string;
  log: (line: string) => void;
  exit: (code: number) => void;
  clock?: SessionClock;
  hostProtocol?: number;
}

interface Peer {
  socket: Socket;
  reader: HostReader;
  ready: boolean;
  lastJob?: { id: number; terminal: string };
}

/**
 * The terminal host: it owns every terminal of one data folder and serves them to one server at a
 * time over a local socket or pipe. It exits 60 seconds after its last running terminal ends and all jobs close.
 */
export class TerminalHost {
  #options: HostOptions;
  #clock: SessionClock;
  #version: number;
  #socketPath: string;
  #server: Server | undefined;
  #peer: Peer | undefined;
  #terminals = new Map<string, HostedTerminal>();
  #byNumber = new Map<number, HostedTerminal>();
  #nextNumber = 1;
  #token = randomBytes(4).toString("hex");
  #idleTimer: unknown;
  #flushing = false;
  #ending = false;
  #socketInode: number | undefined;
  #closePipe?: () => void;

  constructor(options: HostOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemSessionClock;
    this.#version = options.hostProtocol ?? hostProtocol;
    this.#socketPath = join(options.dataDir, terminalsSocketName);
  }

  get terminals(): readonly HostedTerminal[] {
    return [...this.#terminals.values()];
  }

  async listen(): Promise<void> {
    const local = this.#options.local ?? localSystem(process.platform);
    if (local.platform === "win32") {
      this.#closePipe = await listenHostPipe(this.#options.dataDir, local, (socket) =>
        this.#accept(socket),
      );
    } else await this.#listenSocket();
    this.#options.log(`Started the terminal host, pid ${process.pid}`);
    this.#checkIdle();
  }

  async #listenSocket(): Promise<void> {
    try {
      this.#server = await this.#bind();
    } catch (error) {
      if (!isSystemError(error) || error.code !== "EADDRINUSE") throw error;
      if (await answers(this.#socketPath)) throw new Error("Another terminal host is running");
      unlinkSync(this.#socketPath);
      this.#server = await this.#bind();
    }
    tightenFile(this.#socketPath);
    this.#socketInode = lstatSync(this.#socketPath).ino;
  }

  /** Ends the host: its socket is removed, and its shells get a hang-up as the process ends. */
  end(reason: string): void {
    if (this.#ending) return;
    this.#ending = true;
    this.#clock.clearTimeout(this.#idleTimer);
    this.#options.log(`Ending the terminal host ${reason}, with ${this.#terminals.size} terminals`);
    for (const terminal of this.#terminals.values()) terminal.stopTimers();
    if (this.#closePipe) this.#closePipe();
    else if (this.#ownsSocket()) {
      this.#server?.close();
      bestEffort(() => {
        unlinkSync(this.#socketPath);
      });
    }
    this.#options.exit(0);
  }

  #ownsSocket(): boolean {
    try {
      return lstatSync(this.#socketPath).ino === this.#socketInode;
    } catch {
      return false;
    }
  }

  #bind(): Promise<Server> {
    return new Promise((resolve, reject) => {
      const server = createServer((socket) => this.#accept(socket));
      server.once("error", reject);
      server.listen(this.#socketPath, () => {
        server.off("error", reject);
        resolve(server);
      });
    });
  }

  #accept(socket: Socket): void {
    socket.on("error", () => {});
    if (this.#peer !== undefined || this.#ending) {
      socket.destroy();
      return;
    }
    const peer: Peer = { socket, reader: new HostReader(), ready: false };
    this.#peer = peer;
    this.#options.log(`A server connected, with ${this.#terminals.size} terminals here`);
    socket.on("data", (chunk: Buffer) => this.#receive(peer, chunk));
    socket.once("close", () => {
      if (this.#peer !== peer) return;
      this.#peer = undefined;
      for (const terminal of this.#terminals.values()) terminal.disconnected();
      this.#options.log("The server disconnected");
    });
    socket.write(preamble);
    socket.write(
      encodeHostMessage({
        type: "hello",
        jobs: true,
        commands: true,
        windowsShell: true,
        hostProtocol: this.#version,
        pid: process.pid,
        terminals: [...this.#terminals.values()].map(({ record }) => record),
      }),
    );
    this.#flush();
  }

  #receive(peer: Peer, chunk: Buffer): void {
    peer.reader.push(chunk);
    for (;;) {
      if (this.#peer !== peer) return;
      const read = peer.reader.next();
      if (read === undefined) return;
      if (read.kind !== "message") return this.#drop(peer, "the server broke the stream");
      const message = parseServerMessage(read.value);
      if (message === undefined) return this.#drop(peer, "the server sent an invalid message");
      if (message.type === "stop") return this.end("at the server's request");
      if (message.type === "hello") {
        if (message.hostProtocol === this.#version) peer.ready = true;
        else this.#options.log(`A server of version ${message.hostProtocol} connected`);
        continue;
      }
      if (!peer.ready)
        return this.#drop(peer, "the server sent a request without a hello of this version");
      if (message.type === "ack") {
        this.#byNumber.get(message.number)?.acknowledged(message.bytes);
        continue;
      }
      if (message.type === "cancelJob") {
        if (peer.lastJob?.id === message.id) {
          const terminal = this.#terminals.get(peer.lastJob.terminal);
          if (terminal) this.#close(terminal);
          peer.lastJob = undefined;
        }
        continue;
      }
      const { id, type: _, ...request } = message;
      this.#handle(peer, id, request, (outcome) => {
        if (this.#peer === peer) this.#send({ type: "reply", id, ...outcome });
      });
    }
  }

  #drop(peer: Peer, problem: string): void {
    this.#options.log(`Closed the connection to the server: ${problem}`);
    peer.socket.destroy();
  }

  #handle(
    peer: Peer,
    id: number,
    request: HostRequest,
    reply: (outcome: { result: unknown } | { error: HostError }) => void,
  ): void {
    try {
      switch (request.op) {
        case "create": {
          const terminal = this.#create(request);
          if (terminal.job) peer.lastJob = { id, terminal: terminal.id };
          return reply({ result: { terminal } });
        }
        case "input": {
          const terminal = this.#running(request.terminal);
          if (!terminal.input(Buffer.from(request.data))) {
            throw new MethodError(
              errorCode.terminalBusy,
              "The terminal already holds 1 MiB of input it has not taken, so it took none of this.",
            );
          }
          if (request.from === "agent") terminal.record.agentInputAt = this.#clock.now();
          return reply({ result: { terminal: terminal.record } });
        }
        case "resize": {
          const terminal = this.#running(request.terminal);
          terminal.resize(request.cols, request.rows);
          return reply({ result: { terminal: terminal.record } });
        }
        case "close":
          this.#close(this.#get(request.terminal));
          return reply({ result: {} });
        case "snapshot": {
          const terminal = this.#get(request.terminal);
          terminal.afterRead(() => {
            if (this.#terminals.get(request.terminal) !== terminal) {
              return reply({ error: notFound() });
            }
            this.#flush();
            const snapshot = Buffer.from(terminal.snapshot()).toString("base64");
            reply({ result: { offset: terminal.record.offset, snapshot } });
          });
          return;
        }
        case "read": {
          const terminal = this.#get(request.terminal);
          const lines = Math.min(Math.max(request.lines, 1), scrollbackLines);
          terminal.afterRead(() => {
            if (this.#terminals.get(request.terminal) !== terminal) {
              return reply({ error: notFound() });
            }
            this.#flush();
            reply({ result: terminal.read(lines, request.joined) });
          });
          return;
        }
      }
    } catch (error) {
      if (error instanceof MethodError)
        return reply({ error: { code: error.code, message: error.message } });
      throw error;
    }
  }

  #create(request: Extract<HostRequest, { op: "create" }>): HostTerminal {
    const sameTarget = [...this.#terminals.values()].filter(
      ({ record }) =>
        record.target.project === request.target.project &&
        record.target.session === request.target.session,
    );
    if (this.#terminals.size >= maxTerminals) {
      throw new MethodError(
        errorCode.tooManyTerminals,
        `This connection already has ${maxTerminals} terminals, its most.`,
      );
    }
    if (request.job && sameTarget.filter(({ record }) => record.job).length >= maxJobsPerSession)
      throw new MethodError(
        errorCode.tooManyTerminals,
        `A session can have at most ${maxJobsPerSession} open job terminals.`,
      );
    if (sameTarget.length >= maxTerminalsPerTarget) {
      throw new MethodError(
        errorCode.tooManyTerminals,
        `This ${request.target.project === undefined ? "session" : "folder"} already has ${maxTerminalsPerTarget} terminals, its most.`,
      );
    }
    const number = this.#nextNumber++;
    const id = `${this.#token}-${number}`;
    const launchMark = randomBytes(24).toString("base64url");
    const record: HostTerminal = {
      id,
      launchMark,
      number,
      target: request.target,
      name: request.name,
      job: request.job,
      command: request.command,
      title: null,
      folder: request.folder,
      startedBy: request.startedBy,
      cols: request.cols,
      rows: request.rows,
      state: "running",
      offset: 0,
      agentInputAt: null,
      createdAt: this.#clock.now(),
    };
    const system = this.#options.system ?? programs;
    let terminal: HostedTerminal;
    try {
      terminal = new HostedTerminal(
        {
          record,
          shell: request.shell,
          windowsShell: request.windowsShell,
          warning: request.warning,
          env: system.environment(request.env, {
            TERM: "xterm-256color",
            COLORTERM: "truecolor",
            [terminalVariable]: id,
            [terminalLaunchVariable]: launchMark,
          }),
          clock: this.#clock,
          onOutput: () => this.#scheduleFlush(),
          onChanged: (changed) => this.#changed(changed),
        },
        system,
      );
    } catch (error) {
      if (error instanceof MethodError) throw error;
      throw new MethodError(errorCode.internal, "The shell could not be started.");
    }
    if (terminal.pid !== undefined) record.shellPid = terminal.pid;
    this.#terminals.set(id, terminal);
    this.#byNumber.set(number, terminal);
    this.#options.log(
      `Created terminal ${id} for ${targetText(record.target)}, shell pid ${terminal.pid}`,
    );
    this.#checkIdle();
    return record;
  }

  #get(id: string): HostedTerminal {
    const terminal = this.#terminals.get(id);
    if (terminal === undefined) throw new MethodError(notFound().code, notFound().message);
    return terminal;
  }

  #running(id: string): HostedTerminal {
    const terminal = this.#get(id);
    if (terminal.record.state !== "running") {
      throw new MethodError(errorCode.terminalExited, "The terminal's shell has exited.");
    }
    return terminal;
  }

  #close(terminal: HostedTerminal): void {
    this.#flush();
    terminal.close();
    this.#terminals.delete(terminal.record.id);
    this.#byNumber.delete(terminal.record.number);
    this.#options.log(`Closed terminal ${terminal.record.id}`);
    this.#checkIdle();
  }

  #changed(terminal: HostedTerminal): void {
    if (terminal.record.state === "exited") {
      terminal.record.exitedAt ??= this.#clock.now();
      const exit = terminal.record.exit;
      this.#options.log(
        `Terminal ${terminal.record.id} exited with ${exit?.signal === null ? `code ${exit.code}` : `signal ${exit?.signal}`}`,
      );
      this.#checkIdle();
    }
    this.#send({ type: "changed", terminal: terminal.record });
  }

  #checkIdle(): void {
    const running = [...this.#terminals.values()].some(
      ({ record }) => record.state === "running" || record.job !== undefined,
    );
    if (running) {
      this.#clock.clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    } else if (this.#idleTimer === undefined) {
      this.#idleTimer = this.#clock.setTimeout(
        () => this.end(`after ${idleExitMs / 1000} seconds with no running terminal`),
        idleExitMs,
      );
    }
  }

  #scheduleFlush(): void {
    if (this.#flushing) return;
    this.#flushing = true;
    setImmediate(() => this.#flush());
  }

  #flush(): void {
    this.#flushing = false;
    const peer = this.#peer;
    for (const terminal of this.#terminals.values()) {
      for (const chunk of terminal.takeOutput()) {
        if (peer === undefined || peer.socket.destroyed) {
          terminal.release(chunk.length);
          continue;
        }
        peer.socket.write(encodeOutput(terminal.record.number, chunk));
        terminal.sent(chunk.length);
      }
    }
  }

  #send(message: HostMessage): void {
    const peer = this.#peer;
    if (peer === undefined || peer.socket.destroyed) return;
    this.#flush();
    peer.socket.write(encodeHostMessage(message));
  }
}

function notFound(): HostError {
  return { code: errorCode.notFound, message: "No terminal has this id." };
}

function targetText(target: Terminal["target"]): string {
  return target.project === undefined ? `session ${target.session}` : `project ${target.project}`;
}

function answers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Runs the host of the data folder named by `--data`, until it ends. */
export async function runHost(
  argv: readonly string[],
  options: Pick<HostOptions, "hostProtocol"> = {},
): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: { data: { type: "string" } },
    strict: true,
  });
  const dataDir = values.data;
  if (dataDir === undefined) {
    process.stderr.write("Name the data folder with --data\n");
    process.exitCode = 2;
    return;
  }
  if (process.platform === "win32") {
    const folder = await prepareDataDir(windowsHostFolder(dataDir));
    return withPrivateFiles(folder, () => startHost(dataDir, folder.path, options));
  }
  return startHost(dataDir, dataDir, options);
}

async function startHost(
  dataDir: string,
  logDir: string,
  options: Pick<HostOptions, "hostProtocol">,
) {
  const log = hostLogger(join(logDir, terminalsLogName));
  const failed = (error: unknown) => {
    const code = isSystemError(error) ? ` (${error.code})` : "";
    log(`Unexpected error: ${error instanceof Error ? error.name : "not an error"}${code}`);
    process.exit(1);
  };
  process.on("uncaughtException", failed);
  process.on("unhandledRejection", failed);
  const host = new TerminalHost({ dataDir, log, exit: (code) => process.exit(code), ...options });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => host.end(`after ${signal}`));
  }
  if (process.platform !== "win32") {
    process.on("SIGHUP", () => {});
    process.on("SIGUSR1", () => {});
  }
  await host.listen();
}
