import { randomBytes } from "node:crypto";
import type { AdapterOpenOptions } from "./adapter.ts";
import {
  LineSplitter,
  startAgentProcess,
  type AgentProcess,
  type ProcessExit,
} from "./agent-process.ts";
import { onlyToolsEnvironment } from "./opencode-only-tools.ts";
import { fields, OpenCodeHttp, passwordFilter } from "./opencode-http.ts";
import type { SessionClock } from "./timeline.ts";

export interface OpenCodeProgram {
  command: string;
  args: readonly string[];
}

export interface PrivateServer {
  process: Pick<AgentProcess, "close" | "exited">;
  http: OpenCodeHttp;
  events: ReadableStream<Uint8Array>;
}

const failed = "OpenCode's server could not start.";

export function idleConfig(content?: string): string | undefined {
  try {
    const config: unknown = JSON.parse(content ?? "{}");
    if (!fields(config) || (config.experimental !== undefined && !fields(config.experimental)))
      return;
    return JSON.stringify({
      ...config,
      experimental: { ...config.experimental, location_idle_timeout: false },
    });
  } catch {
    return;
  }
}

export async function startOpenCode(
  program: OpenCodeProgram,
  open: Pick<
    AdapterOpenOptions,
    | "env"
    | "folder"
    | "sessionId"
    | "processes"
    | "log"
    | "rawLog"
    | "drop"
    | "report"
    | "clean"
    | "onlyTools"
  >,
  clock: SessionClock,
  onExit: (exit: ProcessExit) => void,
  signal: AbortSignal,
  tools = false,
): Promise<PrivateServer> {
  const alone = open.onlyTools && (await onlyToolsEnvironment(open.env));
  const config = alone ? undefined : tools && idleConfig(open.env.OPENCODE_CONFIG_CONTENT);
  if (tools && !config && !alone)
    open.log(
      "OpenCode's inline settings could not be read. Whaleshark could not disable idle eviction.",
    );
  for (let attempt = 1; ; attempt++) {
    const password = randomBytes(32).toString("base64url");
    const scrub = passwordFilter(password);
    let resolve!: (address: string) => void;
    let reject!: (error: Error) => void;
    const address = new Promise<string>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    let listening = false;
    let taken = false;
    let ready = false;
    let http: OpenCodeHttp | undefined;
    const lines = new LineSplitter(
      4096,
      (line) => {
        if (listening || !line.startsWith("server listening on ")) return;
        listening = true;
        const match = /^server listening on (http:\/\/127\.0\.0\.1:([1-9]\d{0,4}))\r?$/.exec(line);
        if (match && Number(match[2]) <= 65535) resolve(match[1]);
        else reject(new Error(failed));
      },
      () => open.drop("an OpenCode startup line over 4 KiB"),
    );
    const child = await startAgentProcess({
      ...open,
      clock,
      command: program.command,
      args: [...program.args, "serve", "--hostname", "127.0.0.1", "--port", "0"],
      env: {
        ...(alone?.env ?? open.env),
        ...(config && { OPENCODE_CONFIG_CONTENT: config }),
        OPENCODE_PASSWORD: password,
      },
      onOutput(text) {
        if (!listening) lines.push(Buffer.from(text).toString("latin1"));
      },
      onStderr(line) {
        if (line.includes("EADDRINUSE")) taken = true;
      },
      rawLog(line) {
        if (http) http.stderr(line);
        else open.rawLog(scrub(line));
      },
      onExit(exit) {
        http?.close();
        if (alone) void alone.remove();
        if (ready) onExit(exit);
        else reject(new Error(failed));
      },
    });
    const abort = () => {
      reject(new Error(failed));
      http?.close();
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    const timer = clock.setTimeout(() => reject(new Error(failed)), 20_000);
    try {
      const origin = await address;
      open.processes.controlPort?.(child.pid as number, Number(new URL(origin).port || 80));
      http = new OpenCodeHttp(origin, password, open, clock);
      await http.ready(child.pid as number);
      open.log(
        `OpenCode process ${child.pid} listening on ${origin} for session ${open.sessionId}`,
      );
      const events = await http.events();
      ready = true;
      return { process: child, http, events };
    } catch (error) {
      http?.close();
      await child.close();
      if (signal.aborted || !taken || listening || attempt >= 3) throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      clock.clearTimeout(timer);
    }
  }
}
