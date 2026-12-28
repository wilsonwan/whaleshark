import { linux, type Platform } from "../platform";
import { sshEnvironment } from "./command";
import { runLimited, type Spawn } from "./run-limited";
import { plainText } from "./text";

const opensshTimeoutMs = 5_000;
const timedOut = {
  ok: false,
  message: "Checking the ssh program took too long. Press Try again.",
} as const;
const opensshMaxBytes = 1024;
const maxVersionLineCharacters = 120;

export const opensshMissingMessage = "The ssh program was not found. Install OpenSSH 8.4 or newer.";

export type OpenSshCheck = { ok: true; program?: string } | { ok: false; message: string };

export function opensshVersionOk(output: string, platform: Platform = linux): boolean {
  const found = platform.sshMultiplexing
    ? /OpenSSH_(\d+)\.(\d+)/.exec(output)
    : /^OpenSSH_for_Windows_(\d+)\.(\d+)(?:p\d+)?(?:[\s,]|$)/.exec(output);
  if (!found) return false;
  const major = Number(found[1]);
  const minor = Number(found[2]);
  return major > 8 || (major === 8 && minor >= 4);
}

export async function checkOpenSsh(
  env: NodeJS.ProcessEnv,
  spawn?: Spawn,
  signal?: AbortSignal,
): Promise<OpenSshCheck> {
  const run = await runLimited("ssh", ["-V"], {
    timeoutMs: opensshTimeoutMs,
    maxBytes: opensshMaxBytes,
    env,
    spawn,
    signal,
  });
  if (run.kind === "failed" && run.timedOut) return timedOut;
  if (run.kind === "missing") return { ok: false, message: opensshMissingMessage };
  const output = run.kind === "done" ? run.output : "";
  if (opensshVersionOk(output)) return { ok: true };
  return incompatible(output, linux);
}

function incompatible(output: string, platform: Platform): OpenSshCheck {
  const first = plainText((output.split("\n")[0] ?? "").replace(/\r$/, ""));
  const shown = Array.from(first).slice(0, maxVersionLineCharacters).join("");
  return {
    ok: false,
    message: `Whaleshark needs OpenSSH 8.4 or newer. This computer has ${shown === "" ? "no version to report" : shown}.${platform.sshMultiplexing ? "" : " Install a newer OpenSSH for Windows, then press Try again."}`,
  };
}

export class OpenSshGate {
  #platform: Platform;
  #signal?: AbortSignal;
  #env: NodeJS.ProcessEnv;
  #spawn: Spawn | undefined;
  #current: Promise<OpenSshCheck>;
  #running = false;

  constructor(
    env: NodeJS.ProcessEnv,
    spawn?: Spawn,
    platform: Platform = linux,
    signal?: AbortSignal,
  ) {
    this.#signal = signal;
    this.#platform = platform;
    this.#env = env;
    this.#spawn = spawn;
    this.#current = this.#run();
  }

  current(): Promise<OpenSshCheck> {
    return this.#current;
  }

  refresh(): Promise<OpenSshCheck> {
    if (!this.#running) this.#current = this.#run();
    return this.#current;
  }

  #run(): Promise<OpenSshCheck> {
    this.#running = true;
    const run = this.#platform.sshMultiplexing
      ? checkOpenSsh(this.#env, this.#spawn, this.#signal)
      : checkWindows(this.#platform, this.#env, this.#spawn, this.#signal);
    void run.finally(() => (this.#running = false));
    return run;
  }
}

export const windowsMissingMessage =
  "Whaleshark needs Windows' OpenSSH client. Open Start, search for Optional Features, and add OpenSSH Client. Then press Try again.";

async function checkWindows(
  platform: Exclude<Platform, typeof linux>,
  env: NodeJS.ProcessEnv,
  spawn?: Spawn,
  quit?: AbortSignal,
): Promise<OpenSshCheck> {
  const clean = sshEnvironment(env, undefined, platform);
  let result: OpenSshCheck = { ok: false, message: windowsMissingMessage };

  const found = await platform.search(
    clean,
    "ssh",
    opensshTimeoutMs,
    quit,
    async (program, signal) => {
      const run = await runLimited(program, ["-V"], {
        env: clean,
        platform,
        spawn,
        signal,
        timeoutMs: opensshTimeoutMs,
        maxBytes: opensshMaxBytes,
        requireCompleteOutput: true,
      });
      if (run.kind === "failed" && run.timedOut) return { kind: "timeout" as const };
      if (run.kind === "missing") return;
      const output = run.kind === "done" ? run.output : "";
      if (run.kind === "done" && run.exitCode === 0 && opensshVersionOk(output, platform))
        return program;
      result = incompatible(output, platform);
    },
    spawn,
  );
  if (typeof found === "string") return { ok: true, program: found };
  return found ? timedOut : result;
}
