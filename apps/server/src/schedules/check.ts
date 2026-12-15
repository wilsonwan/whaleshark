import { spawn } from "node:child_process";
import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { AgentEnvironment } from "../agent-environment.ts";
import { describeExit, killProcessGroup, type ProcessExit } from "../agent-process.ts";
import type { SessionClock } from "../timeline.ts";

export const stdoutLimit = 16 * 1024;
const stderrLimit = 4 * 1024;
const streamLimit = 64 * 1024;

export function prefix(text: string, bytes: number) {
  const buffer = Buffer.from(text);
  if (buffer.length <= bytes) return text;
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(0, bytes), {
    stream: true,
  });
}

export function report(
  prompt: string,
  output: string,
  scrub: (text: string) => string = (text) => text,
) {
  const introduction = scrub(`${prompt}\n\nThe automation's check script reported:`);
  let length = 3;
  for (const [ticks] of output.matchAll(/`+/g)) length = Math.max(length, ticks.length + 1);
  const fence = "`".repeat(length);
  for (const label of ["text", " text", ""]) {
    const message = `${introduction}\n${fence}${label}\n${output}\n${fence}`;
    if (scrub(message) === message) return message;
  }
  throw new MethodError(errorCode.notAllowed, "The check report cannot be fenced");
}

export class CheckOutput {
  #stdout = Buffer.alloc(stdoutLimit);
  #stderr = Buffer.alloc(stderrLimit);
  #out = 0;
  #err = 0;

  append(stream: "stdout" | "stderr", chunk: Buffer) {
    if (stream === "stdout") {
      if (this.#out < stdoutLimit) chunk.copy(this.#stdout, this.#out);
      this.#out += chunk.length;
      return this.#out <= streamLimit;
    }
    this.#err += chunk.length;
    const count = Math.min(stderrLimit, chunk.length);
    if (count < stderrLimit) this.#stderr.copyWithin(0, count);
    chunk.copy(this.#stderr, stderrLimit - count, chunk.length - count);
    return this.#err <= streamLimit;
  }

  work(scrub: (text: string, cut: boolean) => string) {
    const cut = this.#out > stdoutLimit;
    const raw = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      this.#stdout.subarray(0, this.#out),
      { stream: cut },
    );
    const clean = scrub(raw, cut);
    const output = prefix(clean, stdoutLimit);
    return { output, outputCut: cut || output !== clean };
  }

  diagnostic(scrub: (text: string) => string) {
    const tail = this.#stderr.subarray(Math.max(0, stderrLimit - this.#err));
    const bytes = Buffer.from(scrub(tail.toString("utf8")));
    let start = Math.max(0, bytes.length - stderrLimit);
    while ((bytes[start]! & 0xc0) === 0x80) start++;
    return bytes.toString("utf8", start);
  }
}

interface Launch {
  shell: string;
  cwd: string;
  env: AgentEnvironment;
}

interface Options {
  script: string;
  clock: SessionClock;
  signal: AbortSignal;
  prepare: () => Promise<Launch>;
  scrub: (text: string, cut?: boolean) => string;
}

type Result =
  | { kind: "work"; output: string; outputCut: boolean }
  | { kind: "no-work" }
  | { kind: "failed"; reason: string };

export function runCheck({ script, clock, signal, prepare, scrub }: Options) {
  const started = clock.now();
  return new Promise<Result & { checkMs: number; checkExit?: string | number }>(
    (resolve, reject) => {
      const output = new CheckOutput();
      let exit: ProcessExit = { code: null, signal: null };
      let stop: (() => void) | undefined;
      let done = false;
      const timer = clock.setTimeout(() => finish("the check timed out after 60 seconds"), 60_000);
      const shutdown = () => finish("the server stopped");
      signal.addEventListener("abort", shutdown, { once: true });

      function cleanup() {
        done = true;
        clock.clearTimeout(timer);
        signal.removeEventListener("abort", shutdown);
        stop?.();
      }

      function finish(failure?: string) {
        if (done) return;
        cleanup();
        const meta = {
          checkMs: Math.max(0, clock.now() - started),
          checkExit: exit.code ?? exit.signal ?? undefined,
        };
        if (!failure && exit.code === 0) resolve({ ...meta, kind: "work", ...output.work(scrub) });
        else if (!failure && exit.code === 1) resolve({ ...meta, kind: "no-work" });
        else {
          const cause = failure ?? describeExit(exit);
          const line = output
            .diagnostic(scrub)
            .replace(/\p{Cc}/gu, " ")
            .trim();
          const tail = Array.from(scrub(line))
            .slice(-(500 - cause.length - 2))
            .join("");
          const reason = scrub(tail ? cause + ": " + tail : cause);
          resolve({ ...meta, kind: "failed", reason: Array.from(reason).slice(0, 500).join("") });
        }
      }

      function launch({ shell, cwd, env }: Launch) {
        if (done) return;
        const child = spawn(shell, ["-c", script], {
          cwd,
          env,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let group = child.pid;
        function kill() {
          if (group !== undefined) killProcessGroup(group);
          group = undefined;
        }
        stop = () => {
          kill();
          child.stdout.destroy();
          child.stderr.destroy();
        };
        child.once("error", () => finish("the check shell could not start"));
        child.once("exit", (code, signal) => {
          exit = { code, signal };
          kill();
        });
        child.once("close", () => finish());
        for (const stream of ["stdout", "stderr"] as const) {
          child[stream].on("error", () => finish("could not read " + stream));
          child[stream].on("data", (chunk: Buffer) => {
            if (!done && !output.append(stream, chunk)) finish(stream + " exceeded 64 KiB");
          });
        }
      }
      if (signal.aborted) return shutdown();
      prepare()
        .then(launch, (error: unknown) => {
          if (done) return;
          cleanup();
          reject(error);
        })
        .catch(() => finish("the check shell could not start"));
    },
  );
}
