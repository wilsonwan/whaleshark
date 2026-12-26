import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { programDir } from "@whaleshark/server-release";
import { prefix, SetupError } from "@whaleshark/server-release/setup";
import type { AttemptKind } from "../server-connection";
import type { SignIn } from "../ssh/askpass-server";
import {
  BannerReader,
  maxBytesBeforeStatus,
  maxStderrBytes,
  trackSetup,
  stopChild,
  type CarrierDeps,
} from "../ssh/carrier";
import { plainText } from "../ssh/text";

export { prefix, SetupError };

export const deadlines = {
  probe: 20000,
  stage: 900000,
  install: 180000,
  rollbackPreview: 30000,
  rollback: 120000,
  enableLinger: 20000,
  enableSystemd: 60000,
  tools: 600000,
  handOver: 180000,
};
export type Step =
  | Exclude<keyof typeof deadlines, "stage">
  | "space"
  | "download"
  | "verify"
  | "unpack"
  | "cleanup"
  | "update";
export interface Run {
  action: keyof typeof deadlines;
  signal: AbortSignal;
  progress(step: Step): void;
  guard?(): void;
  /** The check an install starts with, which has changed nothing yet. */
  beforeInstall?: boolean;
}
export type RemoteRun = Run & {
  script: string;
  kind: AttemptKind;
  root?: boolean;
  linuxSystem?: string;
  signInSignal?: AbortSignal;
  liveOnly?: boolean;
};
export interface Local {
  home: string;
  env: NodeJS.ProcessEnv;
}

const marker = Buffer.from("WHALESHARK-SETUP\n");
const unavailable = "The computer cannot be reached.";
export const outputLimit = 65536;
export const stageLineLimit = 4104;
const progressLine = /^(STEP [a-z]+|STAGED \/.*|MISSING)$/;

function append(bytes: Buffer, chunk: Buffer, limit: number) {
  return Buffer.concat([
    bytes.subarray(Math.max(0, bytes.length + chunk.length - limit)),
    chunk.subarray(-limit),
  ]);
}

class Preamble {
  bytes: Buffer = Buffer.alloc(0);
  done = false;
  read(chunk: Buffer) {
    if (this.done) return chunk;
    this.bytes = Buffer.concat([this.bytes, chunk]);
    const at = this.bytes.indexOf(marker);
    if (
      at > maxBytesBeforeStatus ||
      (at < 0 && this.bytes.length >= maxBytesBeforeStatus + marker.length)
    )
      throw new SetupError("The computer printed more than 64 KiB before setup.");
    if (at < 0) return;
    this.done = true;
    const rest = this.bytes.subarray(at + marker.length);
    this.bytes = Buffer.alloc(0);
    return rest;
  }
}

function cutOff({ action, beforeInstall }: Run, reason = "") {
  const unchanged = action === "stage" || beforeInstall;
  const what = unchanged
    ? "The setup was cut off. Nothing was installed."
    : action === "probe" || action === "rollbackPreview"
      ? "The check was cut off before it finished."
      : "The setup was cut off, so it may or may not be done.";
  const next = unchanged || /\bPress /.test(reason) ? "" : "Press Check again.";
  return [what, reason, next].filter(Boolean).join(" ");
}

export class Output {
  stdout: Buffer = Buffer.alloc(0);
  stderr: Buffer = Buffer.alloc(0);
  truncated = false;
  staged = false;
  step: Step;
  failedStep?: Step;
  #line: Buffer = Buffer.alloc(0);
  #long = false;
  #run: Run;
  #limit: number;

  constructor(run: Run) {
    this.#run = run;
    this.step = run.action === "stage" ? "space" : run.action;
    this.#limit =
      run.action.startsWith("rollback") || run.action === "enableLinger" ? 4096 : outputLimit;
  }

  push(chunk: Buffer, error = false) {
    if (error) {
      this.stderr = append(this.stderr, chunk, Math.min(maxStderrBytes, this.#limit));
      return;
    }
    this.truncated ||= this.stdout.length + chunk.length > this.#limit;
    this.stdout = append(this.stdout, chunk, this.#limit);
    if (this.#run.action !== "stage" && this.#run.action !== "install") return;
    while (chunk.length) {
      const end = chunk.indexOf(10);
      const part = end < 0 ? chunk : chunk.subarray(0, end);
      this.#long ||= this.#line.length + part.length >= stageLineLimit;
      if (!this.#long) this.#line = Buffer.concat([this.#line, part]);
      if (end < 0) return;
      const line = this.#long ? "" : this.#line.toString();
      this.#line = Buffer.alloc(0);
      this.#long = false;
      this.staged = /^STAGED \/[^\p{Cc}]*$/u.test(line);
      const step = (["space", "download", "verify", "unpack", "install", "cleanup"] as const).find(
        (s) => line === "STEP " + s,
      );
      if (step && step !== this.step) {
        if (step === "cleanup") this.failedStep = this.step;
        this.#run.progress((this.step = step));
      }
      chunk = chunk.subarray(end + 1);
    }
  }
  get completeStage() {
    return this.staged && !this.#line.length && !this.#long;
  }
  get text() {
    return plainText(this.stdout.toString());
  }
  get error() {
    return plainText(this.stderr.toString());
  }
  failure(code: number, reason: string) {
    const prefix = `${reason} (exit ${code})`;
    const tail = plainText(
      Buffer.concat([this.stdout, Buffer.from("\n"), this.stderr])
        .subarray(-outputLimit)
        .toString(),
    )
      .trimEnd()
      .split("\n")
      .filter((line) => line && !progressLine.test(line))
      .slice(-20)
      .join("\n");
    return new SetupError((prefix + "\n" + tail.slice(prefix.length + 1 - 4000)).trimEnd());
  }
}

export type Result = { output: Output; code: number };
type Remote = {
  deps: CarrierDeps;
  person: boolean;
  signInSignal?: AbortSignal;
  socket?: string;
  script: string;
};

function collect(
  run: Run,
  start: (signIn?: SignIn) => ChildProcess,
  remote?: Remote,
): Promise<Result> {
  const output = new Output(run);
  return new Promise((resolve, reject) => {
    const out = new Preamble(),
      err = new Preamble(),
      banner = new BannerReader();
    let remaining = deadlines[run.action],
      started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let child: ChildProcess;
    let failure: SetupError | undefined;
    let settled = false;
    const directWindows = remote?.deps.platform?.sshMultiplexing === false;
    let signIn: SignIn | undefined;
    function end() {
      const attempt = signIn;
      signIn = undefined;
      remote?.signInSignal?.removeEventListener("abort", abort);
      attempt?.end();
    }
    function stop(message: string) {
      if (failure || settled) return;
      failure = new SetupError(message);
      end();
      stopChild(child);
      if (directWindows && (child.exitCode !== null || child.signalCode !== null)) finish(null);
    }
    const interrupted = (reason: string) => stop(cutOff(run, reason));
    const abort = () => stop("Setup was cancelled.");
    function resume() {
      started = performance.now();
      timer = setTimeout(() => interrupted("The command timed out."), remaining);
    }
    function pause(paused: boolean) {
      if (!signIn || out.done) return;
      if (paused && timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        remaining -= performance.now() - started;
      } else if (!paused && timer === undefined) resume();
    }
    if (remote?.person) {
      if (remote.signInSignal?.aborted) throw new SetupError("Setup was cancelled.");
      signIn = remote.deps.transport.signIn?.(pause, stop);
      if (!signIn) throw new SetupError("Whaleshark could not prepare the SSH prompts.");
    }
    try {
      run.signal.throwIfAborted();
      run.guard?.();
      child = start(signIn);
    } catch (error) {
      end();
      throw error;
    }
    trackSetup(child, remote?.socket);
    resume();
    run.signal.addEventListener("abort", abort, { once: true });
    if (signIn) remote?.signInSignal?.addEventListener("abort", abort, { once: true });
    function read(chunk: Buffer, error: boolean) {
      if (failure || settled) return;
      try {
        const data = remote ? (error ? err : out).read(chunk) : chunk;
        if (!data) {
          if (error && !out.done) {
            for (const address of banner.push(chunk)) {
              if (!signIn)
                return stop(
                  directWindows
                    ? "Tailscale asks you to sign in. Press Check again."
                    : "Tailscale asks you to sign in. Press Connect.",
                );
              signIn.banner(address);
            }
          }
          return;
        }
        if (signIn) {
          if (timer === undefined) resume();
          end();
        }
        output.push(data, error);
      } catch (e) {
        stop(e instanceof SetupError ? e.message : "Could not read the setup result.");
      }
    }
    child.stdout?.on("data", (chunk: Buffer) => read(chunk, false));
    child.stderr?.on("data", (chunk: Buffer) => read(chunk, true));
    child.stdin?.on("error", () => {});
    child.once("error", () => {
      if (settled) return;
      failure ??= new SetupError("Could not start the setup command.");
      if (directWindows) stopChild(child);
      finish(null);
    });
    child.once("exit", () => {
      end();
      if (directWindows && failure) finish(null);
      else if (!settled && !failure && timer === undefined) resume();
    });
    child.once("close", finish);
    function finish(code: number | null) {
      if (settled) return;
      settled = true;
      run.signal.removeEventListener("abort", abort);
      end();
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (remote && code !== null) {
        const reason = remote.deps.transport.explainSetup(
          {
            stdout: out.bytes.subarray(0, maxStderrBytes),
            stderr: err.bytes.subarray(-maxStderrBytes),
          },
          code,
          remote.person,
        );
        if (reason !== undefined) return reject(new SetupError(cutOff(run, reason)));
      }
      if (code === null || (remote && !out.done)) return reject(new SetupError(cutOff(run)));
      resolve({ code, output });
    }
    run.progress(output.step);
    if (remote && !failure) child.stdin?.end(prefix + remote.script + "\n");
  });
}

export async function runRemote(deps: CarrierDeps, live: boolean, run: RemoteRun) {
  const { transport } = deps;
  const client = live && deps.platform?.sshMultiplexing !== false;
  const person = !client && run.kind === "person" && !!transport.signIn;
  const opened = await transport.open("setup", {
    kind: run.kind,
    person,
    shared: client,
    root: run.root,
    linuxSystem: run.linuxSystem,
  });
  if (!opened.ok)
    throw new SetupError("message" in opened.outcome ? opened.outcome.message : unavailable);
  if (run.liveOnly && !live) throw new SetupError("The link is no longer connected.");
  return collect(
    run,
    (signIn) => {
      if ((run.liveOnly || client) && deps.live && !deps.live())
        throw new SetupError("The link is no longer connected.");
      try {
        return opened.start(signIn?.askpass);
      } catch {
        throw new SetupError("Could not start the setup command.");
      }
    },
    {
      deps,
      person,
      signInSignal: run.signInSignal,
      socket: opened.socket,
      script: run.script,
    },
  );
}

function cleaned(local: Local) {
  const env = { ...local.env };
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export function localScript(local: Local, script: string, run: Run) {
  return collect(run, () =>
    spawn("/bin/sh", ["-c", script], {
      cwd: local.home,
      env: cleaned(local),
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
}

export function localRollback(local: Local, run: Run & { action: "rollback" | "rollbackPreview" }) {
  const dir = join(programDir(local), "current");
  const env = cleaned(local);
  return collect(run, () =>
    spawn(
      join(dir, "node"),
      [
        join(dir, "lib/main.js"),
        "rollback",
        ...(run.action === "rollbackPreview" ? ["--dry-run"] : []),
        "--json",
      ],
      { cwd: local.home, env, stdio: ["ignore", "pipe", "pipe"] },
    ),
  );
}
