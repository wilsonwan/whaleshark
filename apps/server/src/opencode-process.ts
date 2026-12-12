import { randomBytes } from "node:crypto";
import type { AdapterOpenOptions } from "./adapter.ts";
import {
  LineSplitter,
  startAgentProcess,
  type AgentProcess,
  type ProcessExit,
} from "./agent-process.ts";
import { OpenCodeHttp } from "./opencode-http.ts";
import type { SessionClock } from "./timeline.ts";

export interface OpenCodeProgram {
  command: string;
  args: readonly string[];
}

export interface PrivateServer {
  process: Pick<AgentProcess, "close">;
  http: OpenCodeHttp;
  events: ReadableStream<Uint8Array>;
}

const failed = "OpenCode's server could not start.";

export async function startOpenCode(
  program: OpenCodeProgram,
  open: AdapterOpenOptions,
  clock: SessionClock,
  onExit: (exit: ProcessExit) => void,
): Promise<PrivateServer> {
  for (let attempt = 1; ; attempt++) {
    const password = randomBytes(32).toString("base64url");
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
      command: program.command,
      args: [...program.args, "serve", "--hostname", "127.0.0.1", "--port", "0"],
      env: { ...open.env, OPENCODE_PASSWORD: password },
      onOutput(text) {
        if (!listening) lines.push(Buffer.from(text).toString("latin1"));
      },
      onStderr(line) {
        if (line.includes("EADDRINUSE")) taken = true;
      },
      rawLog(line) {
        open.rawLog(
          line
            .replaceAll(password, "[hidden]")
            .replaceAll(Buffer.from("opencode:" + password).toString("base64"), "[hidden]"),
        );
      },
      onExit(exit) {
        http?.close();
        if (ready) onExit(exit);
        else reject(new Error(failed));
      },
    });
    const timer = clock.setTimeout(() => reject(new Error(failed)), 20_000);
    try {
      const origin = await address;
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
      if (!taken || listening || attempt >= 3) throw error;
    } finally {
      clock.clearTimeout(timer);
    }
  }
}
