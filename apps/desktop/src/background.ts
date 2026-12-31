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
const saveFailed = {
  ok: false,
  message: "Whaleshark could not save this. Check that the disk is not full, then try again.",
} as const;
const noTray = {
  ok: false,
  message: "Whaleshark could not confirm its system tray icon.",
} as const;

/** Windows starts the app with this when the person signs in. The window then stays closed. */
export const backgroundSwitch = "in-background";

export interface BackgroundState {
  on: boolean;
  trayAvailable?: boolean;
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
  tray?: {
    check(icon: boolean, signal: AbortSignal): Promise<boolean>;
    restore(): void;
    close(): void;
  };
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
  readonly #savedOn: boolean;
  #checking?: Promise<void>;
  #enabling = false;
  #closing = false;
  #hidden = false;
  #monitor?: ReturnType<typeof setInterval>;
  #lifetime = new AbortController();
  #told: boolean;
  #hideIcon?: () => void;
  #changed = new Set<(state: BackgroundState) => void>();
  #closed = new Set<() => void>();

  constructor(options: BackgroundOptions) {
    this.#options = options;
    const { on, told } = this.#saved();
    this.#savedOn = on;
    this.state = options.platform.name === "linux" ? { on: false, trayAvailable: false } : { on };
    this.#told = told;
    options.app.on("before-quit", () => this.shutDown());
  }

  shutDown(): void {
    this.#closing = false;
    this.#quitting = true;
  }

  stop(): void {
    this.shutDown();
    this.#lifetime.abort();
    this.#stopMonitoring();
    this.#removeIcon();
  }

  opened(): void {
    this.#closing = false;
    this.#hidden = false;
  }

  /** Call once when the app is ready. */
  async start(): Promise<void> {
    if (this.#options.platform.name === "linux") {
      if (this.#savedOn) this.#monitorTray();
      await this.look();
      return;
    }
    if (!this.state.on) return;
    this.#hideIcon ??= this.#options.showIcon();
    await this.#startAtSignIn(true);
    await this.look();
  }

  attach(window: BackgroundWindow): void {
    window.on("session-end", () => this.shutDown());
    window.on("close", (event) => {
      if (!this.state.on || this.#quitting) return;
      if (this.#options.platform.name === "linux" && !this.state.trayAvailable) return;
      event.preventDefault();
      const tray = this.#options.tray;
      if (!tray) return this.#hide(window);
      if (this.#closing) return;
      this.#closing = true;
      void this.look().then(() => {
        if (!this.#closing || this.#quitting) return;
        this.#closing = false;
        if (this.state.on && this.state.trayAvailable) this.#hide(window);
        else tray.close();
      });
    });
  }

  #hide(window: BackgroundWindow): void {
    window.hide();
    this.#hidden = true;
    this.#tellOnce();
    for (const listener of this.#closed) listener();
  }

  onChange(listener: (state: BackgroundState) => void): void {
    this.#changed.add(listener);
  }

  /** The window was closed and the app goes on. */
  onClosed(listener: () => void): void {
    this.#closed.add(listener);
  }

  async set(on: boolean): Promise<BackgroundReply> {
    if (this.#options.platform.name === "linux") {
      if (this.#enabling) return { ok: false, message: "Wait for the tray icon to appear." };
      if (on) return this.#enable(true);
      try {
        this.#save({ on, told: this.#told });
      } catch {
        return saveFailed;
      }
      this.#stopMonitoring();
      this.#disable(this.state.trayAvailable === true);
      return { ok: true };
    }
    try {
      this.#save({ on, told: this.#told });
    } catch {
      return saveFailed;
    }
    this.#show({ on });
    if (on) this.#hideIcon ??= this.#options.showIcon();
    else this.#removeIcon();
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

  async #available(icon: boolean): Promise<boolean> {
    try {
      return (await this.#options.tray?.check(icon, this.#lifetime.signal)) === true;
    } catch {
      return false;
    }
  }

  async #enable(save: boolean): Promise<BackgroundReply> {
    if (this.state.on) return { ok: true };
    this.#enabling = true;
    try {
      await this.#checking;
      if (!(await this.#available(false)) || this.#quitting) {
        this.#show({ on: false, trayAvailable: false });
        return noTray;
      }
      try {
        this.#hideIcon = this.#options.showIcon();
      } catch {
        this.#show({ on: false, trayAvailable: true });
        return { ok: false, message: "Whaleshark could not create its system tray icon." };
      }
      if (!(await this.#available(true)) || this.#quitting) {
        this.#disable(false);
        return noTray;
      }
      if (save) {
        try {
          this.#save({ on: true, told: this.#told });
        } catch {
          this.#disable(true);
          return saveFailed;
        }
        this.#monitorTray();
      }
      this.#show({ on: true, trayAvailable: true });
      return { ok: true };
    } finally {
      this.#enabling = false;
    }
  }

  #monitorTray(): void {
    this.#monitor ??= setInterval(() => void this.look(), 5000);
  }

  #stopMonitoring(): void {
    clearInterval(this.#monitor);
    this.#monitor = undefined;
  }

  #removeIcon(): void {
    this.#hideIcon?.();
    this.#hideIcon = undefined;
  }

  #disable(trayAvailable: boolean): void {
    this.#show({ on: false, trayAvailable });
    if (this.#hidden && !this.#quitting) {
      this.#hidden = false;
      this.#options.tray?.restore();
    }
    this.#removeIcon();
  }

  async #lookForTray(): Promise<void> {
    const { on } = this.state;
    const trayAvailable = await this.#available(on);
    if (this.#quitting || this.state.on !== on) return;
    if (!trayAvailable && on) this.#disable(false);
    else this.#show({ on, trayAvailable });
  }

  async look(): Promise<void> {
    if (this.#options.platform.name === "linux") {
      if (this.#enabling || this.#quitting) return;
      if (this.#monitor && !this.state.on) {
        await this.#enable(false);
        return;
      }
      return (this.#checking ??= this.#lookForTray().finally(() => {
        this.#checking = undefined;
      }));
    }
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
    try {
      this.#options.tellWhere();
    } catch (error) {
      this.#options.log(`Could not show the tray notification: ${String(error)}`);
      this.#told = false;
      return;
    }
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
