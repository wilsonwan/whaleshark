import type { ChildProcess } from "node:child_process";
import { windowsProgram } from "../platform";
import type { Spawn } from "../ssh/run-limited";
import { holdScript } from "./scripts";
import { wslEnvironment } from "./transport";

/** WSL gives a system no other name, and none of these mean anything to `cmd.exe`. */
const plainName = /^[A-Za-z0-9._-]+$/;

/**
 * Windows stops a Linux system about half a minute after its last program from Windows ends,
 * whatever services run in it. The holder is such a program. It outlives the app: its standard
 * input ends with the app, and it then ends by itself once no agent works.
 *
 * Node ends its own children on Windows with the app, but not theirs, so `cmd.exe` stands between.
 * A detached `wsl.exe` would outlive the app as well, but it opens a window and never hears that its
 * input ended.
 */
export class Holder {
  #env: NodeJS.ProcessEnv;
  #spawn: Spawn;
  #held?: { system: string; version: string; child: ChildProcess };

  constructor(env: NodeJS.ProcessEnv, spawn: Spawn) {
    this.#env = env;
    this.#spawn = spawn;
  }

  hold(system: string, version: string): void {
    if (this.#held?.system === system && this.#held.version === version) return;
    this.release();
    const shell = windowsProgram(this.#env, "cmd.exe");
    const program = windowsProgram(this.#env, "wsl.exe");
    if (!shell || !program || program.includes("%") || !plainName.test(system)) return;
    const command = `"${program}" --distribution ${system} --cd ~ --exec /bin/sh -s hold`;
    let child: ChildProcess;
    try {
      child = this.#spawn(shell, ["/d", "/s", "/c", `"${command}"`], {
        windowsVerbatimArguments: true,
        windowsHide: true,
        stdio: ["pipe", "ignore", "ignore"],
        env: wslEnvironment(this.#env),
      });
    } catch {
      return;
    }
    const held = { system, version, child };
    this.#held = held;
    const ended = () => {
      if (this.#held === held) this.#held = undefined;
    };
    child.once("error", ended);
    child.once("exit", ended);
    child.stdin?.on("error", () => {});
    child.stdin?.write(`${holdScript}\n`);
    child.unref();
  }

  /** The program goes on until no agent works in that system. */
  release(): void {
    this.#held?.child.stdin?.end();
    this.#held = undefined;
  }
}
