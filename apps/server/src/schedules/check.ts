import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { isAbsolute } from "node:path";
import type { Readable } from "node:stream";
import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { agentVariable, programsOf, signalPrograms } from "../agent-programs.ts";
import type { AgentProcessRecorder } from "../agent-records.ts";
import type { AgentEnvironment } from "../agent-environment.ts";
import { describeExit, killProcessGroup, type ProcessExit } from "../agent-process.ts";
import { osReason } from "../exit.ts";
import type { SessionClock } from "../timeline.ts";
import { launcherShell, ScriptScope, type ScopeStarter } from "./scope.ts";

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
  processes: AgentProcessRecorder;
  script: string;
  clock: SessionClock;
  signal: AbortSignal;
  prepare: () => Promise<Launch>;
  scrub: (text: string, cut?: boolean) => string;
  /** Without it, or when it cannot start the scope, the script runs as a plain child. */
  scope?: ScopeStarter;
  log: (line: string) => void;
}

type Result =
  | { kind: "work"; output: string; outputCut: boolean }
  | { kind: "no-work" }
  | { kind: "failed"; reason: string };

export const memoryReason = "The script used more than half of this computer's memory.";

function oneLine(text: string) {
  return text.replace(/\p{Cc}/gu, " ").trim();
}

export function runCheck({
  processes,
  script,
  clock,
  signal,
  prepare,
  scrub,
  scope,
  log,
}: Options) {
  const started = clock.now();
  return new Promise<Result & { checkMs: number; checkExit?: string | number }>(
    (resolve, reject) => {
      let output = new CheckOutput();
      let scriptScope: ScriptScope | undefined;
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
        if (failure || !scriptScope) return conclude(meta, failure);
        void scriptScope
          .endedForMemory(signal)
          .then((forMemory) =>
            forMemory && exit.code !== 0
              ? resolve({ ...meta, kind: "failed", reason: memoryReason })
              : conclude(meta),
          )
          .catch(reject);
      }

      function conclude(meta: { checkMs: number; checkExit?: string | number }, failure?: string) {
        if (!failure && exit.code === 0) resolve({ ...meta, kind: "work", ...output.work(scrub) });
        else if (!failure && exit.code === 1) resolve({ ...meta, kind: "no-work" });
        else {
          const cause = failure ?? describeExit(exit);
          const line = oneLine(output.diagnostic(scrub));
          const tail = Array.from(scrub(line))
            .slice(-(500 - cause.length - 2))
            .join("");
          const reason = scrub(tail ? cause + ": " + tail : cause);
          resolve({ ...meta, kind: "failed", reason: Array.from(reason).slice(0, 500).join("") });
        }
      }

      async function launch({ shell, cwd, env }: Launch) {
        if (done) return;
        const plain = () => start(shell, ["-c", script], { cwd, env });
        if (!scope) return plain();
        const own = await ScriptScope.prepare(scope, { shell, script, env }, log);
        if (done) return;
        let left = false;
        const leave = (problem: string) => {
          if (done || left) return;
          if (own.started !== false) return finish("could not read whether the script started");
          left = true;
          log(`the script runs without a scope of its own, which could not start: ${problem}`);
          scriptScope = undefined;
          output = new CheckOutput();
          exit = { code: null, signal: null };
          try {
            plain();
          } catch {
            finish("the check shell could not start");
          }
        };
        try {
          start(own.command, own.args, { cwd, env: own.env }, { own, leave });
        } catch (error) {
          leave(osReason(error));
        }
      }

      function start(
        command: string,
        args: string[],
        { cwd, env }: { cwd: string; env: AgentEnvironment },
        scoped?: { own: ScriptScope; leave: (problem: string) => void },
      ) {
        if (isAbsolute(command)) accessSync(command, constants.X_OK);
        const [launcher, ...flags] = launcherShell(process.env.PATH);
        const mark = randomUUID();
        const child = spawn(
          launcher,
          [
            ...flags,
            "-c",
            'read -r whaleshark_start && exec "$0" "$@" </dev/null',
            command,
            ...args,
          ],
          {
            cwd,
            env: { ...env, [agentVariable]: mark },
            detached: true,
            stdio: ["pipe", "pipe", "pipe", ...(scoped ? ["pipe" as const] : [])],
          },
        );
        const stdout = child.stdout as Readable;
        const stderr = child.stderr as Readable;
        let group = child.pid;
        function kill() {
          if (group !== undefined) {
            killProcessGroup(group);
            const left = programsOf(new Set([mark])).filter((program) => program.group !== group);
            signalPrograms(left, "SIGKILL");
            processes.remove(group);
            group = undefined;
          }
          scoped?.own.kill();
        }
        stop = () => {
          kill();
          stdout.destroy();
          stderr.destroy();
        };
        scriptScope = scoped?.own;
        scoped?.own.listen(child.stdio[3] as Readable);
        child.once("error", (error) => {
          if (scoped) scoped.leave(osReason(error));
          else finish("the check shell could not start");
        });
        child.once("exit", (code, signal) => {
          exit = { code, signal };
          kill();
        });
        child.once("close", () => {
          if (!scoped || scoped.own.started === true) finish();
          else scoped.leave(oneLine(output.diagnostic(scrub)) || describeExit(exit));
        });
        if (group !== undefined) {
          child.stdin!.on("error", () => finish("the check shell could not start"));
          try {
            processes.add(group, mark);
            child.stdin!.end("go\n");
          } catch {
            finish("the check shell could not start");
          }
        }
        for (const [name, stream] of [
          ["stdout", stdout],
          ["stderr", stderr],
        ] as const) {
          stream.on("error", () => finish("could not read " + name));
          stream.on("data", (chunk: Buffer) => {
            if (!done && !output.append(name, chunk)) finish(name + " exceeded 64 KiB");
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
