import { createHash } from "node:crypto";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { uptime, userInfo } from "node:os";
import { join } from "node:path";
import { windowsProgram, type Platform } from "../platform";
import { runLimited, type Spawn } from "../ssh/run-limited";
import type { Receive } from "../update/requests";
import { makeUserScript } from "./scripts";
import { readSystems, wslKey } from "./systems";
import {
  noPermission,
  noVirtualisation,
  wslArguments,
  wslEnvironment,
  wslErrorCode,
  wslProblem,
} from "./transport";
import { elevated, installWindowsPart, virtualisationOff, wslInstaller } from "./windows-part";

export type LinuxSetupState =
  | { step: "check" | "permission" | "linux" }
  | { step: "download"; received: number; total: number }
  | { step: "restart" }
  | { step: "failed"; message: string };

/** The Linux that Microsoft offers for WSL by this name, and that this app is tried with. */
export const newSystem = "Ubuntu-24.04";
const fileName = "linux-setup.json";
const installerName = "linux-setup.msi";
/** `wsl.exe --install` reports its progress line by line for as long as it downloads. */
const outputBytes = 16 * 1024 * 1024;
const virtualisation =
  "This computer cannot run Linux yet, because virtualisation is turned off in the settings that it shows before Windows starts (UEFI or BIOS). Turn it on there: it is often called Intel VT-x, AMD-V or SVM, and the maker of the computer explains how to get there. Then try again. On a computer from work, ask the people who manage it.";
/** What `wsl.exe --status` ends with while WSL is not installed. */
const notInstalled = 50;
/** Windows counts the time since its start, and its clock may be set in between. */
const clockSpreadMs = 60_000;
const runOnce = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce";

class Problem extends Error {}

export interface LinuxSetupOptions {
  platform: Platform;
  env: NodeJS.ProcessEnv;
  folder: string;
  spawn: Spawn;
  log: (line: string) => void;
  download: (url: string, signal: AbortSignal, limit: number, receive: Receive) => Promise<void>;
  /** The program that opens again after a restart. */
  app: string;
  changed: () => void;
  /** Linux is there, with a user. Resolves when the app has seen it. */
  done: () => Promise<void>;
  user?: string;
  startedAt?: () => number;
}

/** A Linux user name for the person's Windows name. */
export function linuxUser(name: string): string {
  const plain = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 28);
  return plain || "user";
}

/** Puts a Linux system on a Windows computer that has none, also across a restart of Windows. */
export class LinuxSetup {
  state?: LinuxSetupState;
  #options: LinuxSetupOptions;
  #path: string;
  #closed = new AbortController();

  constructor(options: LinuxSetupOptions) {
    this.#options = options;
    this.#path = join(options.folder, fileName);
  }

  get busy() {
    return !!this.state && this.state.step !== "failed" && this.state.step !== "restart";
  }

  /** Goes on with what the person started before the app or Windows ended. */
  async resume(): Promise<void> {
    let saved: { restartAfter?: unknown };
    try {
      saved = JSON.parse(await readFile(this.#path, "utf8")) as typeof saved;
    } catch {
      return;
    }
    await this.#removeInstaller();
    const { restartAfter } = saved ?? {};
    if (
      typeof restartAfter === "number" &&
      Math.abs(this.#startedAt() - restartAfter) < clockSpreadMs
    )
      return this.#show({ step: "restart" });
    await this.start();
  }

  async start(): Promise<void> {
    if (this.state && this.state.step !== "failed") return;
    this.#show({ step: "check" });
    try {
      await this.#save({});
      if ((await this.#run()) === "restart") return;
      await rm(this.#path, { force: true });
      this.#show({ step: "check" });
      await this.#options.done();
      this.#show(undefined);
    } catch (error) {
      if (this.#closed.signal.aborted) return;
      if (!(error instanceof Problem))
        this.#options.log(`Setting up Linux failed: ${String(error)}`);
      await rm(this.#path, { force: true }).catch(() => {});
      this.#show({
        step: "failed",
        message:
          error instanceof Problem
            ? error.message
            : "Setting up Linux stopped unexpectedly. Try again.",
      });
    }
  }

  async restartWindows(): Promise<boolean> {
    if (this.state?.step !== "restart") return false;
    const run = await this.#command("shutdown.exe", ["/r", "/t", "0"], 30_000);
    return run?.kind === "done" && run.exitCode === 0;
  }

  close() {
    this.#closed.abort();
  }

  #startedAt() {
    return this.#options.startedAt?.() ?? Date.now() - uptime() * 1000;
  }

  #show(state: LinuxSetupState | undefined) {
    if (this.#closed.signal.aborted) return;
    this.state = state;
    this.#options.changed();
  }

  async #save(value: { restartAfter?: number }) {
    await writeFile(this.#path + ".new", JSON.stringify(value) + "\n");
    await rename(this.#path + ".new", this.#path);
  }

  async #command(name: string, args: string[], timeoutMs: number, input?: string) {
    const { env, platform, spawn } = this.#options;
    const program = windowsProgram(env, name);
    if (!program) return;
    return runLimited(program, args, {
      env: wslEnvironment(env),
      platform,
      spawn,
      timeoutMs,
      maxBytes: outputBytes,
      input,
      signal: this.#closed.signal,
    });
  }

  /** Runs `wsl.exe`, and throws its own failure in plain words. */
  async #wsl(args: string[], timeoutMs: number, input?: string) {
    const run = await this.#command("wsl.exe", args, timeoutMs, input);
    this.#closed.signal.throwIfAborted();
    const output = Buffer.from(run?.kind === "done" ? run.output : "");
    const code = wslErrorCode({ stdout: output, stderr: Buffer.alloc(0) });
    return {
      exitCode: run?.kind === "done" ? run.exitCode : undefined,
      code,
      text: String(output),
    };
  }

  #check(run: { exitCode?: number | null; code?: string }, otherwise: string) {
    if (run.exitCode === 0) return;
    const { code } = run;
    this.#options.log(`Setting up Linux: ${code ?? `exit ${run.exitCode ?? "none"}`}`);
    if (code && noPermission.test(code)) throw new Problem(wslProblem(code, "Linux"));
    if (code && noVirtualisation.test(code)) throw new Problem(virtualisation);
    throw new Problem(code ? `${otherwise} Windows reported ${code}.` : otherwise);
  }

  async #run(): Promise<"restart" | undefined> {
    const { env, platform, spawn } = this.#options;
    if (await virtualisationOff({ env, platform, spawn })) throw new Problem(virtualisation);
    const status = await this.#wsl(["--status"], 60_000);
    if (status.exitCode === notInstalled) {
      if (await this.#windowsPart(true)) return "restart";
    } else if (status.code && noPermission.test(status.code)) this.#check(status, "");
    this.#show({ step: "linux" });
    // WSL opens a window of its own that welcomes people, until this says that it was seen.
    await this.#command(
      "reg.exe",
      ["add", wslKey, "/v", "OOBEComplete", "/t", "REG_DWORD", "/d", "1", "/f"],
      10_000,
    );
    const install = () => this.#wsl(["--install", newSystem, "--no-launch"], 3_600_000);
    let made = await install();
    if (made.code && noVirtualisation.test(made.code)) {
      if (await this.#windowsPart(false)) return "restart";
      this.#show({ step: "linux" });
      made = await install();
    }
    if (!made.code?.includes("ERROR_ALREADY_EXISTS"))
      this.#check(
        made,
        "Windows could not install Linux. Check the internet connection and the free space, then try again.",
      );
    await this.#user();
  }

  async #windowsPart(download: boolean): Promise<boolean> {
    const { env, platform, spawn } = this.#options;
    const installer = download ? join(this.#options.folder, installerName) : undefined;
    let code: number | null | undefined;
    try {
      if (installer) await this.#download(installer);
      this.#show({ step: "permission" });
      code = await installWindowsPart(installer, { env, platform, spawn });
    } finally {
      await this.#removeInstaller();
    }
    this.#closed.signal.throwIfAborted();
    this.#options.log(`Setting up Linux: the Windows part ended with ${code ?? "nothing"}`);
    if (code === elevated.refused)
      throw new Problem(
        "Windows did not get permission, so nothing was changed. Try again and press Yes when Windows asks. On a computer from work, ask the people who manage it.",
      );
    if (code !== elevated.done && code !== elevated.restart)
      throw new Problem(
        code === elevated.changedFile
          ? "The downloaded file was damaged, so nothing was installed. Try again."
          : "Windows could not install WSL, its part that runs Linux. Install the updates of Windows, restart it, then try again.",
      );
    if (code === elevated.done) return false;
    await this.#save({ restartAfter: this.#startedAt() });
    await this.#command(
      "reg.exe",
      ["add", runOnce, "/v", "Whaleshark", "/t", "REG_SZ", "/d", `"${this.#options.app}"`, "/f"],
      10_000,
    );
    this.#show({ step: "restart" });
    return true;
  }

  #removeInstaller() {
    return rm(join(this.#options.folder, installerName), { force: true }).catch(() => {});
  }

  async #download(path: string) {
    const { url, size, sha256 } = wslInstaller;
    this.#show({ step: "download", received: 0, total: size });
    const file = await open(path, "w", 0o600);
    const hash = createHash("sha256");
    let shown = 0;
    try {
      await this.#options.download(url, this.#closed.signal, size, async (chunk, received) => {
        await file.writeFile(chunk);
        hash.update(chunk);
        if (received - shown < size / 100) return;
        shown = received;
        this.#show({ step: "download", received, total: size });
      });
    } catch {
      this.#closed.signal.throwIfAborted();
      throw new Problem("The download stopped. Check the internet connection, then try again.");
    } finally {
      await file.close();
    }
    if (hash.digest("hex") !== sha256)
      throw new Problem("The downloaded file was damaged, so nothing was installed. Try again.");
  }

  /** Without this, Linux asks for a name and a password in a window of its own. */
  async #user() {
    const { env, platform, spawn } = this.#options;
    const systems = await readSystems({ env, platform, spawn });
    const system = systems?.find(({ name }) => name === newSystem);
    if (!system)
      throw new Problem("Windows did not keep the new Linux. Restart Windows, then try again.");
    if (!system.unopened) return;
    const made = await this.#wsl(
      wslArguments(newSystem, makeUserScript, true),
      300_000,
      linuxUser(this.#options.user ?? userInfo().username) + "\n",
    );
    const user = /^WHALESHARK-USER ([a-z][a-z0-9_-]{0,31})$/m.exec(made.text)?.[1];
    this.#check(
      user ? made : { ...made, exitCode: made.exitCode || null },
      "Linux is there, but its user could not be made. Try again.",
    );
    this.#check(
      await this.#wsl(["--manage", newSystem, "--set-default-user", user!], 60_000),
      `Update "Windows Subsystem for Linux" in the Microsoft Store, then try again.`,
    );
  }
}
