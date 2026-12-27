import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { windowsProgram, type Platform } from "./platform";
import { runLimited, type Spawn } from "./ssh/run-limited";

const fileName = "background.json";
const entryName = "Whaleshark";
const current = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion";
const signInKey = `${current}\\Run`;
/** Where Windows notes what the person turned off under Startup apps. */
const turnedOffKey = `${current}\\Explorer\\StartupApproved\\Run`;
const registryMs = 10_000;

/** Windows starts the app with this when the person signs in. The window then stays closed. */
export const backgroundSwitch = "in-background";

export interface BackgroundState {
  /** Closing the window leaves the app running, and Windows starts it at sign-in. */
  on: boolean;
  /** Windows does not start the app at sign-in, because the person turned that off there. */
  notAtSignIn?: true;
}

interface Saved {
  on: boolean;
  told: boolean;
}

export type BackgroundReply = { ok: true } | { ok: false; message: string };

interface CloseEvent {
  preventDefault(): void;
}

export interface BackgroundWindow {
  hide(): void;
  on(event: "close", listener: (event: CloseEvent) => void): unknown;
  on(event: "session-end", listener: () => void): unknown;
}

export interface BackgroundOptions {
  app: {
    on(event: "before-quit", listener: () => void): unknown;
    quit(): void;
  };
  /** The app's own folder for what it keeps. */
  folder: string;
  /** What Windows starts at sign-in. Without it, nothing is started then. */
  program?: string;
  entry?: string;
  /** Puts an icon next to the clock until the returned function is called. */
  showIcon: () => () => void;
  /** Whether the person wants to quit, after they read what stops. */
  askToQuit: () => Promise<boolean>;
  /** Tells where the app is, the first time that it goes on without its window. */
  tellWhere: () => void;
  env: NodeJS.ProcessEnv;
  platform: Platform;
  spawn: Spawn;
  log: (line: string) => void;
}

/** Keeps the app running while its window is closed, when the person chose that. */
export class Background {
  state: BackgroundState;
  #options: BackgroundOptions;
  #quitting = false;
  #asking = false;
  #told: boolean;
  #hideIcon?: () => void;
  #changed = new Set<(state: BackgroundState) => void>();
  #closed = new Set<() => void>();

  constructor(options: BackgroundOptions) {
    this.#options = options;
    const { on, told } = this.#saved();
    this.state = { on };
    this.#told = told;
    options.app.on("before-quit", () => {
      this.#quitting = true;
    });
  }

  /** Call when the app is ready. An update moves the program, so its entry is written again. */
  async start(): Promise<void> {
    if (!this.state.on) return;
    this.#hideIcon ??= this.#options.showIcon();
    await this.#startAtSignIn(true);
    await this.look();
  }

  attach(window: BackgroundWindow): void {
    window.on("session-end", () => {
      this.#quitting = true;
    });
    window.on("close", (event) => {
      if (!this.state.on || this.#quitting) return;
      event.preventDefault();
      window.hide();
      this.#tellOnce();
      for (const listener of this.#closed) listener();
    });
  }

  onChange(listener: (state: BackgroundState) => void): void {
    this.#changed.add(listener);
  }

  /** The window was closed and the app goes on. */
  onClosed(listener: () => void): void {
    this.#closed.add(listener);
  }

  async set(on: boolean): Promise<BackgroundReply> {
    const failed = {
      ok: false,
      message: "Whaleshark could not save this. Check that the disk is not full, then try again.",
    } as const;
    try {
      this.#save({ on, told: this.#told });
    } catch {
      return failed;
    }
    this.#show({ on });
    if (on) this.#hideIcon ??= this.#options.showIcon();
    else {
      this.#hideIcon?.();
      this.#hideIcon = undefined;
    }
    const kept = await this.#startAtSignIn(on);
    await this.look();
    return kept
      ? { ok: true }
      : {
          ok: false,
          message: on
            ? "Whaleshark keeps running when you close its window, but Windows did not take it up among the apps that start when you sign in."
            : "Windows still starts Whaleshark when you sign in. Turn that off in the settings of Windows, under Apps, then Startup.",
        };
  }

  /** Reads whether Windows starts the app at sign-in, which the person can change there. */
  async look(): Promise<void> {
    if (!this.state.on || !this.#options.program) return;
    const run = await this.#registry("query", turnedOffKey, "/v", entryName);
    const value = run?.exitCode === 0 ? /REG_BINARY\s+([0-9A-F]{2})/i.exec(run.output)?.[1] : "";
    // An odd first byte means turned off.
    const off = !!value && Number.parseInt(value, 16) % 2 === 1;
    if (this.state.on) this.#show({ on: true, ...(off && { notAtSignIn: true }) });
  }

  cancelQuit(): void {
    this.#quitting = false;
  }

  async quit(): Promise<void> {
    if (this.#asking) return;
    this.#asking = true;
    try {
      if (await this.#options.askToQuit()) this.#options.app.quit();
    } finally {
      this.#asking = false;
    }
  }

  #show(next: BackgroundState): void {
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    for (const listener of this.#changed) listener(next);
  }

  #tellOnce(): void {
    if (this.#told) return;
    this.#told = true;
    this.#options.tellWhere();
    try {
      this.#save({ on: this.state.on, told: true });
    } catch (error) {
      this.#options.log(`Could not note that the person was told: ${String(error)}`);
    }
  }

  #saved(): Saved {
    try {
      const { on, told } = JSON.parse(
        readFileSync(join(this.#options.folder, fileName), "utf8"),
      ) as {
        on?: unknown;
        told?: unknown;
      };
      return { on: on === true, told: told === true };
    } catch {
      return { on: false, told: false };
    }
  }

  #save(saved: Saved): void {
    const path = join(this.#options.folder, fileName);
    const made = `${path}.${process.pid}`;
    writeFileSync(made, JSON.stringify(saved) + "\n");
    renameSync(made, path);
  }

  async #startAtSignIn(on: boolean): Promise<boolean> {
    const { program, log } = this.#options;
    if (!program) return true;
    const entry = ["/v", entryName];
    if (!on && (await this.#registry("query", signInKey, ...entry))?.exitCode === 1) return true;
    const command = `"${this.#options.entry ?? program}" --${backgroundSwitch}`;
    const run = on
      ? await this.#registry("add", signInKey, ...entry, "/t", "REG_SZ", "/d", command, "/f")
      : await this.#registry("delete", signInKey, ...entry, "/f");
    if (run?.exitCode === 0) return true;
    log(`Starting at sign-in could not be turned ${on ? "on" : "off"} in Windows`);
    return false;
  }

  async #registry(...args: string[]) {
    const { env, platform, spawn } = this.#options;
    const program = windowsProgram(env, "reg.exe");
    if (!program) return;
    const run = await runLimited(program, args, {
      env,
      platform,
      spawn,
      timeoutMs: registryMs,
      maxBytes: 16 * 1024,
      stdout: "complete",
    });
    return run.kind === "done" ? run : undefined;
  }
}
