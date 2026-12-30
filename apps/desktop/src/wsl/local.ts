import { spawn as nodeSpawn } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { windowsProgram, type Platform } from "../platform";
import type { DrawVisual } from "../page-drawing";
import { ServerConnection, sshBackoff, type Backoff, type OpenBrowser } from "../server-connection";
import { localMachine, localName, type FailureOutcome } from "../server-state";
import { carrierFor, noAnswerMessage, type CommandQueue } from "../ssh/carrier";
import { runLimited, type Spawn } from "../ssh/run-limited";
import { plainText } from "../ssh/text";
import { ChoiceStore } from "./choice";
import { windowsDrive, type ReadFree, type WindowsDrive } from "./drive";
import { isNetworkFolder, ownFolder, readFolder } from "./folder";
import { Holder } from "./holder";
import { folderScript, logsScript } from "./scripts";
import { LinuxSetup, newSystem, type LinuxSetupOptions, type LinuxSetupState } from "./setup";
import { readSystems, type LinuxSystem } from "./systems";
import { wslArguments, wslEnvironment, wslTransport } from "./transport";

export interface LinuxState {
  /** Putting Linux on this computer, while that goes on or after it failed. */
  setup?: LinuxSetupState;
  systems: { id: string; name: string }[];
  chosen: string | null;
}
export type FolderReply = { path: string } | { message: string };

export interface LinuxOptions {
  platform: Platform;
  env: NodeJS.ProcessEnv;
  /** The app's own folder for what it keeps. */
  folder: string;
  app: { name: string; version: string };
  log: (line: string) => void;
  spawn?: Spawn;
  drawVisual?: DrawVisual;
  openBrowser?: OpenBrowser;
  nextConnection?: () => number;
  backoff?: Backoff;
  /** Keeps Windows awake until the returned function is called. */
  stayAwake?: () => () => void;
  readFree?: ReadFree;
  /** Without it, this app cannot put Linux on this computer. */
  install?: Pick<LinuxSetupOptions, "download" | "app" | "user" | "startedAt">;
}

const name = localName;
const terminateMs = 60_000;
const folderMs = 30_000;
const attemptPollMs = 100;
const noSystem = { state: "not-installed", reason: "no-linux" } as const;

/** The server of this Windows computer, which runs in a Linux system of WSL. */
export class LinuxHere {
  readonly connection: ServerConnection;
  readonly commands: CommandQueue;
  #options: LinuxOptions;
  #spawn: Spawn;
  #choice: ChoiceStore;
  #holder: Holder;
  #systems: LinuxSystem[] = [];
  #chosen?: string;
  #suggested?: string;
  #served: boolean;
  /** Why the last attempt found no server to talk to, so a later one need not start Linux. */
  #without?: FailureOutcome;
  #listeners = new Set<(state: LinuxState) => void>();
  #letSleep?: () => void;
  readonly setup?: LinuxSetup;

  constructor(options: LinuxOptions) {
    this.#options = options;
    this.#spawn = options.spawn ?? nodeSpawn;
    this.#choice = new ChoiceStore(options.folder);
    const choice = this.#choice.read();
    this.#chosen = choice?.system;
    this.#served = choice?.served ?? false;
    this.#holder = new Holder(options.env, this.#spawn);
    const transport = wslTransport({
      platform: options.platform,
      env: options.env,
      spawn: this.#spawn,
      system: (id) => this.#system(id),
      known: () => this.#without,
    });
    const openCarrier = carrierFor({
      platform: options.platform,
      entry: () => ({ id: localMachine, name }),
      transport,
      log: options.log,
    });
    this.commands = openCarrier.setup;
    this.connection = new ServerConnection({
      openCarrier,
      jobsChanged: () => this.#sleepOrNot(),
      portForwardStreams: true,
      socket: "WSL",
      machine: localMachine,
      backoff: options.backoff ?? sshBackoff,
      app: options.app,
      log: options.log,
      drawVisual: options.drawVisual,
      openBrowser: options.openBrowser,
      nextConnection: options.nextConnection,
      noHelloMessage: () => noAnswerMessage(name),
      startsServer: () => this.#served,
    });
    this.connection.onStateChange((state) => {
      if (state.state === "not-installed" && state.reason !== "no-linux")
        this.#without = { state: "not-installed", reason: state.reason };
      else if (state.state !== "connecting") this.#without = undefined;
      if (state.state === "not-installed" && this.#chosen) this.#keep(this.#chosen, false);
      if (state.state !== "connected") return this.#sleepOrNot();
      const system = this.#current();
      if (system) {
        this.#keep(system.id, true);
        this.#holder.hold(system.name, state.server.version);
      }
      this.connection.directory.watch();
    });
    this.connection.directory.onChange(() => this.#sleepOrNot());
    if (options.install)
      this.setup = new LinuxSetup({
        ...options.install,
        platform: options.platform,
        env: options.env,
        folder: options.folder,
        spawn: this.#spawn,
        log: options.log,
        changed: () => {
          this.#sleepOrNot();
          this.#tell();
        },
        done: () => this.#lookAgain(),
      });
  }

  async #lookAgain() {
    await this.#attemptEnd();
    this.connection.retry("person");
    await this.#attemptEnd();
  }

  /** Resolves when the connection tries nothing, or has more to say than that Linux is missing. */
  async #attemptEnd() {
    const missing = () => {
      const { state } = this.connection;
      return state.state === "not-installed" && state.reason === "no-linux";
    };
    while (this.connection.attempting && missing()) await setTimeout(attemptPollMs);
  }

  #tell() {
    for (const listener of this.#listeners) listener(this.state);
  }

  /** After a change to the system, the next attempt looks again. */
  forget(): void {
    this.#without = undefined;
  }

  #sleepOrNot() {
    const { working, keepAwake } = this.connection.directory;
    const awake =
      ((working || this.connection.jobsRunning) && keepAwake !== false) || !!this.setup?.busy;
    if (awake) this.#letSleep ??= this.#options.stayAwake?.();
    else {
      this.#letSleep?.();
      this.#letSleep = undefined;
    }
  }

  #keep(id: string, served: boolean) {
    if (this.#chosen === id && this.#served === served && this.#choice.read()) return;
    this.#chosen = id;
    this.#served = served;
    try {
      this.#choice.write({ system: id, served });
    } catch {
      this.#options.log("The chosen Linux system could not be saved");
    }
  }

  #current(): LinuxSystem | undefined {
    return (
      this.#systems.find((system) => system.id === this.#chosen) ??
      this.#systems.find((system) => system.id === this.#suggested) ??
      this.#systems[0]
    );
  }

  async #read(): Promise<boolean> {
    const { env, platform } = this.#options;
    const found = await readSystems({ env, platform, spawn: this.#spawn });
    if (!found) return false;
    const usable = found.some((system) => !system.unopened);
    const systems =
      this.setup && !usable ? found.filter((system) => system.name !== newSystem) : found;
    const before = this.state;
    this.#systems = systems;
    this.#suggested = this.#current()?.id;
    const { state } = this.connection;
    if (
      before.chosen !== this.#suggested &&
      state.state === "not-installed" &&
      state.reason === "no-systemd"
    ) {
      this.forget();
      this.connection.restart(state.socket, "person");
    }
    if (JSON.stringify(this.state) !== JSON.stringify(before)) this.#tell();
    return true;
  }

  async #system(id?: string): ReturnType<Parameters<typeof wslTransport>[0]["system"]> {
    if (!(await this.#read()))
      return {
        ok: false,
        outcome: {
          state: "unavailable",
          message: "Windows did not say which Linux systems it has.",
        },
      };
    const system =
      id === undefined ? this.#current() : this.#systems.find((item) => item.id === id);
    if (!system) return { ok: false, outcome: noSystem };
    if (system.unopened)
      return {
        ok: false,
        outcome: {
          state: "unavailable",
          message: `${plainText(system.name)} has no user yet. Open ${plainText(system.name)} once from the Start menu and make one, then try again.`,
        },
      };
    return { ok: true, system };
  }

  get state(): LinuxState {
    return {
      systems: this.#systems.map(({ id, name }) => ({ id, name: plainText(name) })),
      chosen: this.#current()?.id ?? null,
      ...(this.setup?.state && { setup: this.setup.state }),
    };
  }

  onChange(listener: (state: LinuxState) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Whether the choice changed. The caller then starts the connection again. */
  choose(id: unknown): boolean {
    if (id === this.#current()?.id || !this.#systems.some((system) => system.id === id))
      return false;
    this.#keep(id as string, false);
    this.#without = undefined;
    this.#holder.release();
    this.#tell();
    return true;
  }

  async #wsl(args: string[], timeoutMs: number, input?: string) {
    const { env, platform } = this.#options;
    const program = windowsProgram(env, "wsl.exe");
    if (!program) return;
    return runLimited(program, args, {
      env: wslEnvironment(env),
      platform,
      spawn: this.#spawn,
      timeoutMs,
      maxBytes: 64 * 1024,
      input,
    });
  }

  /** Runs a script in the chosen system. Undefined when there is none to run it in. */
  async run(
    script: string,
    { root, input, timeoutMs }: { root?: boolean; input?: string; timeoutMs: number },
  ) {
    const chosen = await this.#system();
    if (!chosen.ok) return;
    return this.#wsl(wslArguments(chosen.system.name, script, root), timeoutMs, input);
  }

  /** The Windows drive that holds the disk of the chosen system, when Windows tells it. */
  drive(): Promise<WindowsDrive | undefined> {
    return windowsDrive(this.#current()?.folder, this.#options.readFree);
  }

  /** Stops the chosen system and nothing else. Windows starts it again for the next command. */
  async restart(id: string): Promise<boolean> {
    const chosen = await this.#system(id);
    if (!chosen.ok) return false;
    this.#holder.release();
    const run = await this.#wsl(["--terminate", chosen.system.name], terminateMs);
    this.#without = undefined;
    return run?.kind === "done" && run.exitCode === 0;
  }

  /** Where Linux finds a folder that the person chose in Windows. */
  async folder(path: string): Promise<FolderReply> {
    const chosen = await this.#system();
    if (!chosen.ok) return { message: "Whaleshark cannot reach Linux on this computer." };
    const { name } = chosen.system;
    const own = ownFolder(path, name);
    if (own) return { path: own };
    if (isNetworkFolder(path))
      return {
        message: `${plainText(name)} cannot reach that folder. Choose one on a drive of this computer.`,
      };
    const run = await this.#wsl(wslArguments(name, folderScript), folderMs, path + "\n");
    const folder = run?.kind === "done" && run.exitCode === 0 ? readFolder(run.output) : undefined;
    return folder
      ? { path: folder }
      : { message: `${plainText(name)} cannot reach ${plainText(path)}.` };
  }

  /** Where Windows finds the server's logs. */
  async logs(): Promise<string | undefined> {
    const chosen = await this.#system();
    if (!chosen.ok) return;
    const run = await this.#wsl(wslArguments(chosen.system.name, logsScript), folderMs);
    return run?.kind === "done" && run.exitCode === 0 ? readFolder(run.output) : undefined;
  }

  close(): void {
    this.setup?.close();
    this.#listeners.clear();
    this.#letSleep?.();
    this.#letSleep = undefined;
    this.#holder.release();
  }
}
