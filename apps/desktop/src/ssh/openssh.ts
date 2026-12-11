import { runLimited, type Spawn } from "./run-limited";
import { plainText } from "./text";

export const opensshTimeoutMs = 5_000;
export const opensshMaxBytes = 1024;
export const maxVersionLineCharacters = 120;

export const opensshMissingMessage = "The ssh program was not found. Install OpenSSH 8.4 or newer.";

export type OpenSshCheck = { ok: true } | { ok: false; message: string };

/** Whether `ssh -V` output names OpenSSH 8.4 or newer. */
export function opensshVersionOk(output: string): boolean {
  const found = /OpenSSH_(\d+)\.(\d+)/.exec(output);
  if (!found) return false;
  const major = Number(found[1]);
  const minor = Number(found[2]);
  return major > 8 || (major === 8 && minor >= 4);
}

/** Runs `ssh -V` and judges it. */
export async function checkOpenSsh(env: NodeJS.ProcessEnv, spawn?: Spawn): Promise<OpenSshCheck> {
  const run = await runLimited("ssh", ["-V"], {
    timeoutMs: opensshTimeoutMs,
    maxBytes: opensshMaxBytes,
    env,
    spawn,
  });
  if (run.kind === "missing") return { ok: false, message: opensshMissingMessage };
  const output = run.kind === "done" ? run.output : "";
  if (opensshVersionOk(output)) return { ok: true };
  const first = plainText(output.split("\n")[0] ?? "").replace(/\r$/, "");
  const shown = Array.from(first).slice(0, maxVersionLineCharacters).join("");
  return {
    ok: false,
    message: `Whaleshark needs OpenSSH 8.4 or newer. This computer has ${shown === "" ? "no version to report" : shown}.`,
  };
}

/** The check once at start, and again on request. Runs never overlap. */
export class OpenSshGate {
  #env: NodeJS.ProcessEnv;
  #spawn: Spawn | undefined;
  #current: Promise<OpenSshCheck>;
  #running = false;

  constructor(env: NodeJS.ProcessEnv, spawn?: Spawn) {
    this.#env = env;
    this.#spawn = spawn;
    this.#current = this.#run();
  }

  /** The latest result, or the run that makes it. */
  current(): Promise<OpenSshCheck> {
    return this.#current;
  }

  /** Runs the check again, unless one is running, and resolves with its result. */
  refresh(): Promise<OpenSshCheck> {
    if (!this.#running) this.#current = this.#run();
    return this.#current;
  }

  #run(): Promise<OpenSshCheck> {
    this.#running = true;
    const run = checkOpenSsh(this.#env, this.#spawn);
    void run.finally(() => (this.#running = false));
    return run;
  }
}
