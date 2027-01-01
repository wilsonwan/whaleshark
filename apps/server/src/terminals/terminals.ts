import { spawn } from "node:child_process";
import { lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  errorCode,
  jobNameSchema,
  maxConnectionAttachments,
  maxServerAttachments,
  maxTerminalFrameBytes,
  terminalOpenPageFeature,
  maxTerminals,
  maxTerminalsPerTarget,
  type WindowsShell,
  type WindowsShells,
  type FolderCommand,
  type EventData,
  type EventName,
  type Result,
  type Terminal,
  type TerminalStartedBy,
} from "@whaleshark/protocol";
import type { AgentEnvironment } from "../agent-environment.ts";
import {
  endpointPath,
  localSystem,
  type LocalSystem,
} from "../../../../packages/local-server/src/local-server.ts";
import { windowsHostFolder, type HostEndpoint } from "./host-endpoint.ts";
import { killGraceMs, killProcessGroup } from "../agent-process.ts";
import { programs, type Programs } from "../program.ts";
import { programsOf, signalPrograms, type Program } from "../agent-programs.ts";
import type { Transfers } from "../connection.ts";
import { quote } from "../log.ts";
import { MethodError } from "../method-error.ts";
import { maxSocketPathBytes } from "../paths.ts";
import { readProcess } from "../process-stat.ts";
import type { SessionClock } from "../timeline.ts";
import {
  HostConnection,
  hostRequestLimitMs,
  unavailable,
  type HostEvents,
  type HostHello,
} from "./host-connection.ts";
import {
  terminalVariable,
  maxReadLines,
  maxJobsPerSession,
  parseHostTerminal,
  parseReadResult,
  parseSnapshotResult,
  terminalsSocketName,
  type HostResults,
  type HostTerminal,
  type ReadResult,
  type TerminalSize,
} from "./host-protocol.ts";
import { runsProgram } from "./foreground.ts";
import type { TerminalJobs } from "./jobs.ts";
import type { HostLaunch } from "./launch.ts";
import { pageOpener } from "./page-opener.ts";
import { newestLines } from "./newest-lines.ts";
import { preferredShell, windowsLaunch, discoverWindowsShells } from "./shell.ts";
import { OutputWaits, type WaitCondition, type WaitOutcome } from "./output-waits.ts";

/** How long a new host has to answer on its socket. */
export const hostStartLimitMs = 10_000;
/** While a connection holds more unsent output than this, it gets no terminal output. */
export const maxHeldTerminalOutput = 1024 * 1024;
/** A connection that fell behind is caught up once its unsent output is below this. */
export const resumeTerminalOutputBelow = 256 * 1024;
/** Changes made by a title or an agent's input go out at most once in this time, per terminal. */
export const changeIntervalMs = 1000;
const behindCheckMs = 50;
const startCheckMs = 50;

export type Target = Terminal["target"];

export type EventSender = <N extends EventName>(name: N, data: EventData<N>) => void;

export const unsupportedJobs = "This terminal host does not support jobs.";

export interface TerminalsOptions {
  system?: Programs;
  local?: LocalSystem;
  windowsShell?: () => WindowsShell;
  shellsChecked?: (shells: WindowsShells) => void;
  launched?: (terminal: HostTerminal, pid: number, mark: string) => void;
  checkCreate?: (session: string, job: boolean, command?: FolderCommand) => void;
  isSetup?: (terminal: string) => boolean;
  /** The data folder, by its real path. */
  dataDir: string;
  log: (line: string) => void;
  clock: SessionClock;
  /** The working folder of a target, by its real path, or a MethodError. */
  folder: (target: Target) => Promise<string>;
  environment: () => Promise<AgentEnvironment>;
  shell: () => string;
  launch: () => HostLaunch;
  startLimitMs?: number;
}

interface Snapshot {
  snapshot: Uint8Array;
  offset: number;
}

interface Entry {
  launchMark?: string;
  finalSnapshot?: Snapshot;
  finalRows?: ReadResult;
  finalLines?: ReadResult;
  shellPid: number | undefined;
  terminal: Terminal;
  exitedAt?: number;
  number: number | undefined;
  attachments: Set<Attachment>;
  lastChangeAt: number | undefined;
  changeTimer: unknown;
}

interface Attachment {
  pages: boolean;
  entry: Entry;
  transfers: Transfers;
  transfer: number;
  sendEvent: EventSender;
  state: "starting" | "pending" | "live" | "behind" | "resyncing";
  queued: Uint8Array[];
  queuedBytes: number;
  release: () => void;
}

interface Peer {
  attachments: Map<number, Attachment>;
  behind: boolean;
  turn: Promise<void>;
}

type AutomaticCommand =
  | ((folder: string) => void)
  | { folder: string; beforeCleanup: () => Promise<void> };

type HostState =
  | { kind: "none" }
  | { kind: "connecting"; ready: Promise<HostConnection | undefined> }
  | { kind: "connected"; connection: HostConnection; pid: number }
  | { kind: "unavailable"; reason: string }
  | { kind: "stopped" };

export async function closeSetupTerminal(
  terminals: Pick<Terminals, "close" | "setupShell">,
  id: string,
) {
  const marks = new Set([id]);
  const shell = terminals.setupShell(id);
  let programs = programsOf(marks, terminalVariable, shell ? [shell] : []);
  await terminals.close(id);
  const checkMs = 50;
  for (let waited = 0; ; waited += checkMs) {
    programs = programsOf(marks, terminalVariable, programs);
    if (!programs.length) return;
    if (waited >= 2 * killGraceMs)
      throw new MethodError(errorCode.timedOut, "Some setup processes are still running.");
    if (waited === 0) signalPrograms(programs, "SIGTERM");
    else if (waited >= killGraceMs) signalPrograms(programs, "SIGKILL");
    await delay(checkMs);
  }
}

/**
 * The server's terminals: the ones its terminal host holds, and those lost with an earlier host,
 * with the connections attached to each.
 */
export class Terminals {
  jobs?: TerminalJobs;
  #supportsJobs = false;
  #supportsCommands = false;
  #supportsWindowsShell = false;

  exitedAt(id: string) {
    return this.#entries.get(id)?.exitedAt;
  }

  isSetup(id: string): boolean {
    return this.#options.isSetup?.(id) ?? false;
  }

  setupShell(id: string): Program | undefined {
    const entry = this.#entries.get(id);
    const pid = entry?.shellPid;
    if (!pid || entry.terminal.state !== "running" || this.#host.kind !== "connected") return;
    const shell = readProcess(pid);
    if (shell?.parent === this.#host.pid && shell.group === pid) return { pid, ...shell };
  }

  #options: TerminalsOptions;
  #endpoint: HostEndpoint;
  #host: HostState = { kind: "none" };
  #entries = new Map<string, Entry>();
  #byNumber = new Map<number, Entry>();
  #peers = new Map<Transfers, Peer>();
  #pages: ReturnType<typeof pageOpener>;
  #attachments = 0;
  #watchers = new Set<EventSender>();
  #waits: OutputWaits;
  #creating: Promise<unknown> = Promise.resolve();
  #sessionCreates = new Map<string, Promise<unknown>>();
  #behindTimer: unknown;

  constructor(options: TerminalsOptions) {
    this.#options = options;
    this.#waits = new OutputWaits(options.clock);
    const local =
      options.local ?? localSystem(options.system?.windows ? "win32" : process.platform);
    this.#endpoint =
      local.platform === "win32"
        ? { folder: windowsHostFolder(options.dataDir), system: local }
        : join(options.dataDir, terminalsSocketName);
    if (
      typeof this.#endpoint === "string" &&
      Buffer.byteLength(this.#endpoint) > maxSocketPathBytes
    ) {
      this.#host = {
        kind: "unavailable",
        reason: `The data folder's path is too long for the terminal host's socket, which Linux keeps to ${maxSocketPathBytes} bytes, so this server has no terminals.`,
      };
      return;
    }
    const ready = this.#adopt();
    this.#host = { kind: "connecting", ready };
  }

  get offersFolderCommands() {
    return (
      this.#host.kind === "none" || (this.#host.kind === "connected" && this.#supportsCommands)
    );
  }

  /** Resolves once the server has adopted the host it found at its start, or found none. */
  async settled(): Promise<void> {
    if (this.#host.kind === "connecting") await this.#host.ready;
  }

  #present(terminal: Terminal) {
    const copy = { ...terminal };
    if (copy.job && this.jobs) copy.job = this.jobs.name(copy.target.session!, copy.job);
    return copy;
  }

  *sessionShells(): Iterable<[number | string, string]> {
    for (const { shellPid, terminal, number } of this.#entries.values()) {
      if (number === undefined || terminal.state !== "running" || !terminal.target.session)
        continue;
      yield [terminalVariable + "=" + terminal.id, terminal.target.session];
      if (shellPid !== undefined) yield [shellPid, terminal.target.session];
    }
  }

  /** Every terminal, or a target's, oldest first. */
  list(target?: Target): Terminal[] {
    return [...this.#entries.values()]
      .filter(({ terminal }) => target === undefined || sameTarget(terminal.target, target))
      .map(({ terminal }) => this.#present(terminal));
  }

  /** Whether a job runs in a terminal, or a program that a person or an agent started there. */
  async busy(): Promise<boolean> {
    await this.settled();
    const running = this.list().filter(({ state }) => state === "running");
    if (running.length === 0 || this.#host.kind !== "connected") return false;
    return (
      running.some(({ job, command, foreground }) => job || command || foreground) ||
      ((await runsProgram(this.#host.pid)) ?? true)
    );
  }

  /** Sends every later change to a terminal as an event, until the returned function is called. */
  watch(send: EventSender): () => void {
    this.#watchers.add(send);
    return () => this.#watchers.delete(send);
  }

  opening(session: string): boolean {
    return this.#sessionCreates.has(session);
  }

  async settleSession(session: string): Promise<void> {
    await this.settled();
    await this.#sessionCreates.get(session);
  }

  create(
    target: Target,
    size: TerminalSize,
    startedBy: TerminalStartedBy,
    signal?: AbortSignal,
    job?: string,
    command?: FolderCommand,
    automatic?: AutomaticCommand,
  ): Promise<Terminal> {
    const created = this.#creating.then(() =>
      this.#create(target, size, startedBy, signal, job, command, automatic),
    );
    const done = created.catch(() => {});
    this.#creating = done;
    const { session } = target;
    if (session !== undefined) {
      this.#sessionCreates.set(session, done);
      void done.then(() => {
        if (this.#sessionCreates.get(session) === done) this.#sessionCreates.delete(session);
      });
    }
    return created;
  }

  /** Types into a terminal. An agent's input sets `agentInputAt`. */
  async input(id: string, data: string, from: TerminalStartedBy): Promise<void> {
    const entry = this.#running(id);
    await this.#connection().request<HostResults["input"]>(
      { op: "input", terminal: id, data, from },
      ({ terminal }) => {
        if (from === "agent") this.#update(entry, terminal, false);
      },
    );
  }

  async resize(id: string, size: TerminalSize): Promise<Terminal> {
    const entry = this.#running(id);
    await this.#connection().request<HostResults["resize"]>(
      { op: "resize", terminal: id, ...size },
      ({ terminal }) => this.#update(entry, terminal, true),
    );
    return this.#present(entry.terminal);
  }

  /** Hangs up a terminal's shell and removes it; an exited or lost one is only removed. */
  async close(id: string, removal = false): Promise<void> {
    const entry = this.#get(id);
    if (entry.terminal.job && entry.terminal.state === "lost") await this.settled();
    if (entry.terminal.job) await this.jobs?.beforeClose(this.#present(entry.terminal), removal);
    if (entry.number !== undefined && this.#host.kind === "connected") {
      await this.#host.connection.request({ op: "close", terminal: id }).catch((error: unknown) => {
        if (!(error instanceof MethodError && error.code === errorCode.notFound)) throw error;
      });
    }
    if (this.#entries.get(id) !== entry) return;
    this.#remove(entry);
    if (entry.terminal.job) this.jobs?.closed(id);
    this.#options.log(`Closed terminal ${id} of ${targetText(entry.terminal.target)}`);
  }

  /** The last `lines` lines of a terminal's scrollback and screen, as text. */
  async read(id: string, lines: number, deadline?: number, joined = false): Promise<ReadResult> {
    if (!Number.isInteger(lines) || lines < 1 || lines > maxReadLines) {
      throw new MethodError(errorCode.invalidParams, `Read 1 to ${maxReadLines} lines.`);
    }
    const entry = this.#get(id);
    const job = entry.terminal.job && this.jobs;
    const saved = joined || entry.terminal.job ? entry.finalLines : entry.finalRows;
    if (!saved && entry.number === undefined) throw lost();
    if (saved && deadline !== undefined && this.#options.clock.now() >= deadline) {
      throw new MethodError(errorCode.timedOut, "The terminal read deadline passed.");
    }
    const result = saved
      ? { ...saved, lines: saved.lines.slice(job ? 0 : -lines) }
      : parseReadResult(
          await this.#connection().request(
            { op: "read", terminal: id, lines: job ? maxReadLines : lines, joined },
            undefined,
            deadline,
          ),
        );
    if (result === undefined) throw unavailable("The terminal host sent an invalid reply.");
    if (job)
      result.lines = job.screen(id, entry.terminal.target.session!, result.lines).slice(-lines);
    return result;
  }

  /** What a terminal shows, as text, for a terminal that was created for `target`. */
  async text(target: Target, id: string): Promise<Result<"terminals.read">> {
    if (!sameTarget(this.#get(id).terminal.target, target)) throw unknownTerminal();
    return newestLines((await this.read(id, maxReadLines, undefined, true)).lines);
  }

  async waitFor(
    id: string,
    condition: WaitCondition,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WaitOutcome> {
    const entry = this.#get(id);
    return this.#waits.wait(id, condition, timeoutMs, entry.terminal.state, signal);
  }

  /**
   * Attaches a transfer of a connection to a terminal: the reply gives the snapshot's offset and
   * size, then the snapshot and the output after it follow in data frames.
   */
  async attach(
    id: string,
    transfer: number,
    call: {
      features?: readonly string[];
      transfers: Transfers;
      sendEvent: EventSender;
      afterReply(callback: () => void): void;
    },
  ): Promise<Result<"terminals.attach">> {
    const entry = this.#get(id);
    if (entry.number === undefined && !entry.finalSnapshot) throw lost();
    const peer = this.#peers.get(call.transfers) ?? {
      attachments: new Map(),
      behind: false,
      turn: Promise.resolve(),
    };
    if (peer.attachments.size >= maxConnectionAttachments) {
      throw new MethodError(
        errorCode.tooManyAttachments,
        `This connection already has ${maxConnectionAttachments} terminal transfers, its most.`,
      );
    }
    if (this.#attachments >= maxServerAttachments) {
      throw new MethodError(
        errorCode.tooManyAttachments,
        `The server already has ${maxServerAttachments} terminal transfers, its most.`,
      );
    }
    const attachment: Attachment = {
      pages: call.features?.includes(terminalOpenPageFeature) === true,
      entry,
      transfers: call.transfers,
      transfer,
      sendEvent: call.sendEvent,
      state: "starting",
      queued: [],
      queuedBytes: 0,
      release: () => {},
    };
    if (!call.transfers.open(transfer, () => this.#detach(attachment))) {
      throw new MethodError(
        errorCode.invalidParams,
        `This connection already has an open transfer numbered ${transfer}.`,
      );
    }
    this.#peers.set(call.transfers, peer);
    peer.attachments.set(transfer, attachment);
    entry.attachments.add(attachment);
    this.#attachments++;
    const previous = peer.turn;
    peer.turn = new Promise((resolve) => (attachment.release = resolve));
    let snapshot: Uint8Array;
    let offset: number;
    try {
      await previous;
      await this.#drained(attachment);
      if (!this.#isAttached(attachment)) throw this.#attachEnded(attachment);
      ({ snapshot, offset } = await this.#snapshot(attachment, "pending"));
    } catch (error) {
      if (this.#isAttached(attachment)) {
        this.#detach(attachment);
        call.transfers.close(transfer);
      }
      throw error;
    }
    call.afterReply(() => this.#begin(attachment, snapshot));
    return { terminal: this.#present(entry.terminal), offset, snapshotBytes: snapshot.length };
  }

  /** Ends a transfer of a connection. One it does not have is ignored. */
  detach(transfers: Transfers, transfer: number): void {
    const attachment = this.#peers.get(transfers)?.attachments.get(transfer);
    if (attachment === undefined) return;
    this.#detach(attachment);
    transfers.close(transfer);
  }

  /** Lets go of the host, which goes on with every terminal. */
  stop(): void {
    const host = this.#host;
    this.#host = { kind: "stopped" };
    this.#pages?.close();
    if (host.kind === "connected") host.connection.close();
    this.#options.clock.clearTimeout(this.#behindTimer);
    for (const entry of this.#entries.values()) this.#options.clock.clearTimeout(entry.changeTimer);
  }

  #get(id: string): Entry {
    const entry = this.#entries.get(id);
    if (entry === undefined) throw unknownTerminal();
    return entry;
  }

  #running(id: string): Entry {
    const entry = this.#get(id);
    if (entry.terminal.state === "lost") throw lost();
    if (entry.terminal.state !== "running") {
      throw new MethodError(errorCode.terminalExited, "The terminal's shell has exited.");
    }
    return entry;
  }

  #connection(): HostConnection {
    if (this.#host.kind !== "connected") throw unavailable("The terminal host is not running.");
    return this.#host.connection;
  }

  #windowsLaunch(system: Programs, env: AgentEnvironment) {
    const choice = this.#options.windowsShell?.() ?? "auto";
    const shells = discoverWindowsShells(system, env, choice);
    this.#options.shellsChecked?.(shells);
    if (!this.#supportsWindowsShell && choice !== "auto")
      throw unavailable("Restart the terminal host to use the chosen shell.");
    return windowsLaunch(choice, shells);
  }

  async #create(
    target: Target,
    size: TerminalSize,
    startedBy: TerminalStartedBy,
    signal?: AbortSignal,
    job?: string,
    command?: FolderCommand,
    automatic?: AutomaticCommand,
  ): Promise<Terminal> {
    signal?.throwIfAborted();
    await this.settled();
    if (this.#host.kind === "unavailable") throw unavailable(this.#host.reason);
    const cleanup = typeof automatic === "object" ? automatic : undefined;
    if (job !== undefined && (!target.session || !jobNameSchema.safeParse(job).success))
      throw new MethodError(errorCode.invalidParams, "A job needs a session and a valid name.");
    if (target.session && !cleanup)
      this.#options.checkCreate?.(target.session, job !== undefined, command);
    const folder = cleanup?.folder ?? (await this.#options.folder(target));
    const env = { ...(await this.#options.environment()) };
    signal?.throwIfAborted();
    const connection = await this.#ensureHost();
    signal?.throwIfAborted();
    if (target.session && !cleanup)
      this.#options.checkCreate?.(target.session, job !== undefined, command);
    const entries = [...this.#entries.values()];
    const ofTarget = entries.filter(({ terminal }) => sameTarget(terminal.target, target));
    if (command) {
      if (startedBy !== "user" || !target.session || job || !this.#options.checkCreate)
        throw new MethodError(errorCode.notAllowed, "Choose a command in a session.");
      if (!this.#supportsCommands)
        throw unavailable("Restart the terminal host to run saved commands.");
      const running = ofTarget.find(
        ({ terminal }) => terminal.state === "running" && terminal.command?.line === command.line,
      );
      if (running && automatic)
        throw new MethodError(
          errorCode.conflict,
          "This command is already running in another terminal.",
        );
      if (running) return this.#present(running.terminal);
    }
    if (job !== undefined) {
      if (!this.#supportsJobs) throw unavailable(unsupportedJobs);
      if (ofTarget.filter((e) => e.terminal.job).length >= maxJobsPerSession)
        throw new MethodError(
          errorCode.tooManyTerminals,
          "A session can have at most 4 open job terminals. Close one first.",
        );
      job = this.jobs?.name(target.session!, job) ?? job;
    }
    const full =
      ofTarget.length >= maxTerminalsPerTarget
        ? ofTarget
        : entries.length >= maxTerminals
          ? entries
          : [];
    const finished = full.find(
      ({ terminal, attachments }) =>
        terminal.state !== "running" && attachments.size === 0 && this.isSetup(terminal.id),
    );
    if (finished) {
      await this.close(finished.terminal.id);
      return this.#create(target, size, startedBy, signal, job, command, automatic);
    }
    if (startedBy === "agent" && ofTarget.length >= maxTerminalsPerTarget) {
      const oldest = ofTarget.find(
        ({ terminal }) => terminal.startedBy === "agent" && terminal.state === "exited",
      );
      if (oldest) {
        await this.close(oldest.terminal.id);
        signal?.throwIfAborted();
        return this.#create(target, size, startedBy, signal, job, command, automatic);
      }
    }
    if (entries.length >= maxTerminals) {
      throw new MethodError(
        errorCode.tooManyTerminals,
        `This connection already has ${maxTerminals} terminals, its most. Close one first.`,
      );
    }
    if (ofTarget.length >= maxTerminalsPerTarget) {
      throw new MethodError(
        errorCode.tooManyTerminals,
        `This ${target.project === undefined ? "session" : "folder"} already has ${maxTerminalsPerTarget} terminals, its most. Close one first.`,
      );
    }
    const names = new Set(ofTarget.map(({ terminal }) => terminal.name));
    let n = 1;
    while (names.has(`Terminal ${n}`)) n++;
    if (target.session && startedBy === "user" && !automatic) this.#pages?.install(env);
    if (typeof automatic === "function") automatic(folder);
    if (cleanup) {
      await cleanup.beforeCleanup();
      signal?.throwIfAborted();
    }
    const system = this.#options.system ?? programs;
    const launch = system.windows
      ? this.#windowsLaunch(system, env)
      : { shell: preferredShell(system, this.#options.shell, command?.line) };
    let entry: Entry | undefined;
    await connection.request<HostResults["create"]>(
      {
        op: "create",
        target,
        name: command?.name ?? `Terminal ${n}`,
        command,
        folder,
        ...launch,
        env,
        startedBy,
        cols: size.cols,
        rows: size.rows,
        job,
      },
      (result) => {
        const record = parseHostTerminal(result.terminal);
        if (record !== undefined && record.job === job) entry = this.#keepTerminal(record);
      },
      undefined,
      automatic && ((record) => this.#closeLateSetup(record)),
    );
    if (entry === undefined) throw unavailable("The terminal host sent an invalid reply.");
    if (signal?.aborted) {
      if (entry.terminal.job) this.jobs?.cancel(entry.terminal.id);
      if (automatic) await closeSetupTerminal(this, entry.terminal.id);
      else await this.close(entry.terminal.id);
      throw signal.reason;
    }
    this.#options.log(`Created terminal ${entry.terminal.id} for ${targetText(target)}`);
    this.#broadcast(entry);
    return this.#present(entry.terminal);
  }

  #closeLateSetup(record: HostTerminal): void {
    this.#broadcast(this.#keepTerminal(record));
    closeSetupTerminal(this, record.id).catch(() =>
      this.#options.log(`Could not stop setup terminal ${record.id}, which started too late`),
    );
  }

  #keepTerminal(record: HostTerminal): Entry {
    const { shellPid, shellExecutable: _shell, number, exitedAt, launchMark, ...terminal } = record;
    if (shellPid && launchMark) this.#options.launched?.(record, shellPid, launchMark);
    const entry: Entry = {
      launchMark,
      shellPid,
      terminal,
      exitedAt,
      number,
      attachments: new Set(),
      lastChangeAt: undefined,
      changeTimer: undefined,
    };
    this.jobs?.track(terminal);
    this.#entries.set(terminal.id, entry);
    this.#byNumber.set(number, entry);
    this.#waits.track(terminal.id, terminal.offset);
    if (terminal.state === "exited") this.#saveScreen(entry);
    return entry;
  }

  #revive(entry: Entry, record: HostTerminal): void {
    if (entry.terminal.state === "exited") {
      entry.number = record.number;
      this.#byNumber.set(record.number, entry);
      if (!entry.finalSnapshot || !entry.finalLines || (!entry.terminal.job && !entry.finalRows))
        this.#saveScreen(entry);
      return;
    }
    for (const attachment of entry.attachments) {
      this.#detach(attachment);
      attachment.transfers.close(attachment.transfer);
    }
    const { shellPid, shellExecutable: _shell, number, exitedAt, launchMark, ...terminal } = record;
    if (shellPid && launchMark) this.#options.launched?.(record, shellPid, launchMark);
    entry.exitedAt = exitedAt;
    entry.launchMark = launchMark;
    entry.shellPid = shellPid;
    entry.number = number;
    this.#byNumber.set(number, entry);
    if (terminal.exit === undefined) delete entry.terminal.exit;
    if (terminal.foreground === undefined) delete entry.terminal.foreground;
    Object.assign(entry.terminal, terminal, { job: entry.terminal.job });
    this.#waits.restart(terminal.id, terminal.offset);
    if (terminal.state === "exited") this.#saveScreen(entry);
    this.#options.log(`Terminal ${terminal.id} of ${targetText(terminal.target)} was found again`);
    this.#broadcast(entry);
  }

  #remove(entry: Entry): void {
    const { id } = entry.terminal;
    this.#entries.delete(id);
    if (entry.number !== undefined) this.#byNumber.delete(entry.number);
    this.#options.clock.clearTimeout(entry.changeTimer);
    for (const attachment of entry.attachments) {
      this.#detach(attachment);
      attachment.transfers.close(attachment.transfer);
    }
    this.#waits.ended(id, "closed");
    for (const send of this.#watchers) send("terminals.removed", { terminal: id });
  }

  #update(entry: Entry, record: HostTerminal, now: boolean): void {
    if (this.#entries.get(record.id) !== entry) return;
    const {
      shellPid: _pid,
      shellExecutable: _shell,
      number: _,
      offset: __,
      launchMark: _mark,
      exitedAt,
      ...fields
    } = record;
    entry.exitedAt = exitedAt;
    if (fields.exit === undefined) delete entry.terminal.exit;
    if (fields.foreground === undefined) delete entry.terminal.foreground;
    Object.assign(entry.terminal, fields, { job: entry.terminal.job });
    if (now) this.#broadcast(entry);
    else this.#broadcastLater(entry);
  }

  #broadcast(entry: Entry): void {
    this.#options.clock.clearTimeout(entry.changeTimer);
    entry.changeTimer = undefined;
    entry.lastChangeAt = this.#options.clock.now();
    for (const send of this.#watchers)
      send("terminals.changed", { terminal: this.#present(entry.terminal) });
  }

  #broadcastLater(entry: Entry): void {
    if (entry.changeTimer !== undefined) return;
    const since =
      entry.lastChangeAt === undefined ? Infinity : this.#options.clock.now() - entry.lastChangeAt;
    if (since >= changeIntervalMs) return this.#broadcast(entry);
    entry.changeTimer = this.#options.clock.setTimeout(() => {
      if (this.#entries.get(entry.terminal.id) === entry) this.#broadcast(entry);
    }, changeIntervalMs - since);
  }

  #events(how: "adopted" | "started"): HostEvents {
    return {
      hello: (hello, connection) => this.#connected(hello, connection, how),
      output: (number, data) => this.#output(number, data),
      changed: (record) => this.#changed(record),
      lateCommand: (record) => this.#broadcast(this.#keepTerminal(record)),
      closed: (connection) => this.#hostClosed(connection),
    };
  }

  async #adopt(): Promise<HostConnection | undefined> {
    const connection = await this.#takeOver();
    if (connection === undefined && this.#host.kind === "connecting") this.#host = { kind: "none" };
    return connection;
  }

  async #takeOver(): Promise<HostConnection | undefined> {
    const { log, clock } = this.#options;
    let probe;
    try {
      probe = await HostConnection.probe(this.#endpoint, this.#events("adopted"), clock, log);
    } catch {
      probe = { kind: "silent" as const };
    }
    if (this.#host.kind === "stopped") {
      if (probe.kind === "answered") probe.connection.close();
      return undefined;
    }
    switch (probe.kind) {
      case "answered":
        return probe.connection;
      case "absent":
        return undefined;
      case "refused":
        if (typeof this.#endpoint !== "string") return undefined;
        this.#removeSocket(this.#endpoint);
        log("Removed the terminal host's socket, which no host answered on");
        return undefined;
      case "other":
        probe.connection.stop();
        log(
          `Stopped the terminal host${probe.pid === undefined ? "" : `, pid ${probe.pid},`} of version ${probe.version}; ${probe.terminals} terminals ended`,
        );
        await this.#socketGone();
        return undefined;
      case "silent":
        if (typeof this.#endpoint !== "string") return undefined;
        this.#removeSocket(this.#endpoint);
        log(
          `The terminal host did not answer within 5 seconds, so it is left alone and its socket removed`,
        );
        return undefined;
    }
  }

  #connected(hello: HostHello, connection: HostConnection, how: "adopted" | "started"): void {
    if (this.#host.kind === "stopped") {
      connection.close();
      return;
    }
    this.#host = { kind: "connected", connection, pid: hello.pid };
    if (process.platform === "linux" && !this.#options.system?.windows)
      this.#pages ??= pageOpener(this.#options.dataDir, (id, mark, url) => {
        const entry = this.#entries.get(id);
        if (!entry || this.#host.kind !== "connected" || entry.launchMark !== mark) return;
        const { terminal } = entry;
        if (
          !terminal.target.session ||
          terminal.startedBy !== "user" ||
          terminal.state !== "running" ||
          this.isSetup(id)
        )
          return;
        for (const attachment of entry.attachments) {
          if (attachment.pages && attachment.state === "live")
            attachment.sendEvent("terminals.openPage", {
              terminal: id,
              transfer: attachment.transfer,
              url,
            });
        }
      });
    this.#supportsCommands = hello.commands === true;
    this.#supportsWindowsShell = hello.windowsShell === true;
    this.#supportsJobs = hello.jobs === true;
    for (const record of hello.terminals) {
      const known = this.#entries.get(record.id);
      if (known === undefined) this.#keepTerminal(record);
      else if (known.number === undefined) this.#revive(known, record);
    }
    if (this.jobs?.ready) this.jobs.reconcile();
    this.#options.log(
      how === "adopted"
        ? `Adopted the terminal host, pid ${hello.pid}, with ${hello.terminals.length} terminals`
        : `Started the terminal host, pid ${hello.pid}`,
    );
  }

  #ensureHost(): Promise<HostConnection> {
    const host = this.#host;
    switch (host.kind) {
      case "connected":
        return Promise.resolve(host.connection);
      case "unavailable":
        return Promise.reject(unavailable(host.reason));
      case "stopped":
        return Promise.reject(unavailable("The server is stopping."));
      case "connecting":
        return host.ready.then((connection) => connection ?? this.#ensureHost());
      case "none": {
        const ready = this.#start().catch((error: unknown) => {
          if (this.#host.kind === "connecting") this.#host = { kind: "none" };
          throw error;
        });
        this.#host = { kind: "connecting", ready };
        return ready as Promise<HostConnection>;
      }
    }
  }

  async #start(): Promise<HostConnection> {
    const { log, clock } = this.#options;
    const limitMs = this.#options.startLimitMs ?? hostStartLimitMs;
    const found = await this.#takeOver();
    if (found !== undefined) return found;
    if (this.#stopping()) throw unavailable("The server is stopping.");
    const launch = this.#options.launch();
    const started = await this.#launch(launch);
    const deadline = clock.now() + limitMs;
    for (;;) {
      const remaining = deadline - clock.now();
      if (started.exited) throw unavailable("The terminal host ended as it started.");
      if (remaining <= 0) break;
      const probe = await HostConnection.probe(
        this.#endpoint,
        this.#events("started"),
        clock,
        log,
        remaining,
      );
      if (probe.kind === "answered") {
        if (this.#stopping()) {
          probe.connection.close();
          throw unavailable("The server is stopping.");
        }
        return probe.connection;
      }
      if (probe.kind === "other") probe.connection.close();
      if (probe.kind === "silent") break;
      await new Promise((resolve) => clock.setTimeout(() => resolve(undefined), startCheckMs));
    }
    if (launch.kind === "detached" && started.pid !== undefined) killProcessGroup(started.pid);
    if (launch.kind === "unit") stopUnit(launch.unit);
    log(
      `The terminal host did not answer within ${limitMs / 1000} seconds of its start, so it was ended`,
    );
    throw unavailable(`The terminal host did not start within ${limitMs / 1000} seconds.`);
  }

  #stopping(): boolean {
    return this.#host.kind === "stopped";
  }

  #launch(launch: HostLaunch): Promise<{ pid: number | undefined; exited: boolean }> {
    return new Promise((resolve, reject) => {
      const failed = () => reject(unavailable("The terminal host could not be started."));
      let start;
      try {
        start =
          launch.kind === "unit"
            ? { ...launch, options: {} }
            : (this.#options.system ?? programs).start(launch.command, launch.args);
      } catch {
        return failed();
      }
      const child = spawn(start.command, start.args, {
        detached: launch.kind === "detached",
        ...start.options,
        stdio: "ignore",
        cwd: "/",
      });
      const started = { pid: child.pid, exited: false };
      child.once("error", failed);
      child.once("exit", (code) => {
        started.exited = launch.kind === "detached" || code !== 0;
        if (launch.kind === "unit") {
          if (code === 0) resolve(started);
          else reject(unavailable("The service manager could not start the terminal host."));
        }
      });
      if (launch.kind === "detached") {
        child.unref();
        child.once("spawn", () => resolve(started));
      }
    });
  }

  async #socketGone(): Promise<void> {
    const { clock } = this.#options;
    const deadline = clock.now() + hostRequestLimitMs;
    while (clock.now() < deadline) {
      try {
        if (typeof this.#endpoint === "string") lstatSync(this.#endpoint);
        else this.#endpoint.system.files.read(endpointPath(this.#endpoint.folder, "win32"));
      } catch {
        return;
      }
      await new Promise((resolve) => clock.setTimeout(() => resolve(undefined), startCheckMs));
    }
  }

  #removeSocket(path: string): void {
    try {
      if (lstatSync(path).isSocket()) unlinkSync(path);
    } catch {
      return;
    }
  }

  #output(number: number, data: Uint8Array): void {
    const entry = this.#byNumber.get(number);
    if (entry !== undefined) {
      entry.terminal.offset += data.length;
      this.#waits.output(entry.terminal.id, data);
      for (const attachment of entry.attachments) this.#forward(attachment, data);
    }
    if (this.#host.kind === "connected") this.#host.connection.ack(number, data.length);
  }

  #forward(attachment: Attachment, data: Uint8Array): void {
    const peer = this.#peers.get(attachment.transfers);
    if (peer === undefined) return;
    switch (attachment.state) {
      case "starting":
      case "behind":
      case "resyncing":
        return;
      case "pending":
        if (peer.behind) return;
        attachment.queued.push(data);
        attachment.queuedBytes += data.length;
        if (attachment.queuedBytes + attachment.transfers.unsentBytes() > maxHeldTerminalOutput) {
          this.#fallBehind(peer);
        }
        return;
      case "live":
        if (peer.behind) return;
        if (attachment.transfers.unsentBytes() > maxHeldTerminalOutput) {
          this.#fallBehind(peer);
          return;
        }
        attachment.transfers.write(attachment.transfer, data);
    }
  }

  #fallBehind(peer: Peer): void {
    peer.behind = true;
    for (const attachment of peer.attachments.values()) {
      clearQueue(attachment);
      if (attachment.state === "live" || attachment.state === "resyncing") {
        attachment.state = "behind";
      }
    }
    this.#checkBehind();
  }

  #checkBehind(): void {
    if (this.#behindTimer !== undefined) return;
    this.#behindTimer = this.#options.clock.setTimeout(() => {
      this.#behindTimer = undefined;
      let waiting = false;
      for (const [transfers, peer] of this.#peers) {
        const attachments = [...peer.attachments.values()];
        const lagging = attachments.filter(
          ({ state, entry }) =>
            state === "behind" && (entry.number !== undefined || entry.finalSnapshot),
        );
        const resyncing = attachments.some(({ state }) => state === "resyncing");
        if (!peer.behind && lagging.length === 0 && !resyncing) continue;
        if (transfers.unsentBytes() >= resumeTerminalOutputBelow) {
          waiting = true;
          continue;
        }
        peer.behind = false;
        if (lagging.length > 0 || resyncing) waiting = true;
        const next = lagging[0];
        if (next !== undefined && !resyncing) this.#resync(next);
      }
      if (waiting) this.#checkBehind();
    }, behindCheckMs);
  }

  #resync(attachment: Attachment): void {
    attachment.state = "resyncing";
    this.#snapshot(attachment, "live").catch(() => {
      if (attachment.state === "resyncing") attachment.state = "behind";
    });
  }

  #saveScreen(entry: Entry): void {
    const connection = this.#connection();
    const terminal = entry.terminal.id;
    const failed = () => {
      if (this.#entries.get(terminal) === entry)
        this.#options.log(`Could not save the final screen of terminal ${terminal}`);
    };
    connection
      .request({ op: "snapshot", terminal }, (raw) => {
        entry.finalSnapshot = snapshotFrom(raw);
      })
      .catch(failed);
    for (const joined of entry.terminal.job ? [true] : [false, true]) {
      connection
        .request({ op: "read", terminal, lines: maxReadLines, joined }, (raw) => {
          entry[joined ? "finalLines" : "finalRows"] = parseReadResult(raw);
        })
        .catch(failed);
    }
  }

  async #snapshot(attachment: Attachment, next: "pending" | "live"): Promise<Snapshot> {
    const { entry } = attachment;
    let taken: Snapshot | undefined;
    const receive = (screen: Snapshot | undefined) => {
      if (!screen || !this.#isAttached(attachment)) return;
      taken = screen;
      if (next === "pending") {
        attachment.state = "pending";
        return;
      }
      if (attachment.state !== "resyncing") return;
      attachment.sendEvent("terminals.resync", {
        transfer: attachment.transfer,
        offset: taken.offset,
        snapshotBytes: taken.snapshot.length,
      });
      this.#writeFrames(attachment, taken.snapshot);
      attachment.state = "live";
    };
    if (entry.finalSnapshot) receive(entry.finalSnapshot);
    else {
      if (entry.number === undefined) throw lost();
      await this.#connection().request({ op: "snapshot", terminal: entry.terminal.id }, (raw) =>
        receive(snapshotFrom(raw)),
      );
    }
    if (taken === undefined) {
      if (!this.#isAttached(attachment)) throw this.#attachEnded(attachment);
      throw unavailable("The terminal host sent an invalid reply.");
    }
    return taken;
  }

  async #drained(attachment: Attachment): Promise<void> {
    while (attachment.transfers.unsentBytes() >= maxHeldTerminalOutput) {
      if (!this.#isAttached(attachment)) return;
      await new Promise<void>((resolve) =>
        this.#options.clock.setTimeout(() => resolve(), behindCheckMs),
      );
    }
  }

  #begin(attachment: Attachment, snapshot: Uint8Array): void {
    attachment.release();
    if (!this.#isAttached(attachment) || attachment.state !== "pending") return;
    this.#writeFrames(attachment, snapshot);
    const peer = this.#peers.get(attachment.transfers);
    if (peer?.behind) {
      attachment.state = "behind";
      clearQueue(attachment);
      return;
    }
    for (const data of attachment.queued) attachment.transfers.write(attachment.transfer, data);
    clearQueue(attachment);
    attachment.state = "live";
  }

  #writeFrames(attachment: Attachment, bytes: Uint8Array): void {
    for (let offset = 0; offset < bytes.length; offset += maxTerminalFrameBytes) {
      attachment.transfers.write(
        attachment.transfer,
        bytes.subarray(offset, offset + maxTerminalFrameBytes),
      );
    }
  }

  #attachEnded(attachment: Attachment): MethodError {
    if (this.#entries.get(attachment.entry.terminal.id) !== attachment.entry) {
      return unknownTerminal();
    }
    return new MethodError(
      errorCode.notFound,
      "The transfer was ended before its attach finished, so it has no snapshot.",
    );
  }

  #isAttached(attachment: Attachment): boolean {
    return (
      this.#peers.get(attachment.transfers)?.attachments.get(attachment.transfer) === attachment
    );
  }

  #detach(attachment: Attachment): void {
    const peer = this.#peers.get(attachment.transfers);
    if (peer?.attachments.get(attachment.transfer) !== attachment) return;
    peer.attachments.delete(attachment.transfer);
    if (peer.attachments.size === 0) this.#peers.delete(attachment.transfers);
    attachment.entry.attachments.delete(attachment);
    clearQueue(attachment);
    attachment.release();
    this.#attachments--;
  }

  #changed(record: HostTerminal): void {
    const entry = this.#entries.get(record.id);
    if (entry === undefined || entry.number !== record.number) return;
    const exited = entry.terminal.state === "running" && record.state === "exited";
    this.#update(entry, record, exited);
    if (!exited) return;
    this.#saveScreen(entry);
    const exit = record.exit;
    this.#options.log(
      `Terminal ${record.id} of ${targetText(record.target)} exited with ${exit?.signal ? `signal ${exit.signal}` : `code ${exit?.code}`}`,
    );
    this.#waits.ended(record.id, "exited");
  }

  #hostClosed(connection: HostConnection): void {
    const host = this.#host;
    if (host.kind !== "connected" || host.connection !== connection) return;
    this.#host = { kind: "none" };
    const held = [...this.#byNumber.values()];
    this.#byNumber.clear();
    const unfinished = held.filter((entry) => entry.terminal.state !== "exited");
    for (const entry of held) entry.number = undefined;
    this.#options.log(
      `The terminal host, pid ${host.pid}, ended; ${unfinished.length} terminals lost`,
    );
    if (this.jobs && held.some((e) => e.terminal.job)) {
      const ready = this.#adopt();
      this.#host = { kind: "connecting", ready };
      void ready.then((connection) => {
        if (!connection) this.jobs?.reconcile();
      });
    }
    for (const entry of unfinished) {
      entry.terminal.state = "lost";
      delete entry.terminal.foreground;
      delete entry.terminal.exit;
      for (const attachment of entry.attachments) clearQueue(attachment);
      this.#options.log(
        `Terminal ${entry.terminal.id} of ${targetText(entry.terminal.target)} was lost`,
      );
      this.#waits.ended(entry.terminal.id, "lost");
      this.#broadcast(entry);
    }
  }
}

function snapshotFrom(raw: unknown): Snapshot | undefined {
  const result = parseSnapshotResult(raw);
  if (result) return { snapshot: Buffer.from(result.snapshot, "base64"), offset: result.offset };
  return undefined;
}

function unknownTerminal(): MethodError {
  return new MethodError(errorCode.notFound, "No terminal has this id.");
}

function lost(): MethodError {
  return new MethodError(
    errorCode.terminalExited,
    "The terminal was lost with its host, so it has no screen.",
  );
}

function clearQueue(attachment: Attachment): void {
  attachment.queued = [];
  attachment.queuedBytes = 0;
}

function sameTarget(a: Target, b: Target): boolean {
  return a.project === b.project && a.session === b.session;
}

function targetKind(target: Target): "project" | "session" {
  return target.project === undefined ? "session" : "project";
}

function targetText(target: Target): string {
  return `${targetKind(target)} ${quote(target.project ?? target.session ?? "", 64)}`;
}

function stopUnit(unit: string): void {
  const child = spawn("systemctl", ["--user", "stop", "--no-block", unit], { stdio: "ignore" });
  child.once("error", () => {});
  child.unref();
}
