import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import {
  deafScripts,
  init,
  interruptedResult,
  standInScriptName,
  standInScripts,
  type StandInPlayer,
} from "./claude-code-stand-in-scripts.ts";

const [version = "0.0.0", ...sdkArguments] = process.argv.slice(2);

if (sdkArguments.includes("--version")) {
  process.stdout.write(`${version} (Claude Code)\n`);
  process.exit(0);
}

process.stdout.on("error", () => process.exit(0));

let counter = 0;
let running: { controller: AbortController; deaf: boolean } | undefined;
const waiting: string[] = [];

async function writeLine(line: string): Promise<void> {
  if (!process.stdout.write(`${line}\n`)) await once(process.stdout, "drain");
}

const write = (message: unknown) => writeLine(JSON.stringify(message));

async function play(text: string): Promise<void> {
  const name = standInScriptName(text);
  const controller = new AbortController();
  const deaf = deafScripts.has(name);
  running = { controller, deaf };
  const signal = deaf ? undefined : controller.signal;
  const player: StandInPlayer = {
    write,
    writeLine,
    sleep: (ms) => sleep(ms, undefined, signal ? { signal } : {}),
    exit: (code) => {
      // Pipes are written synchronously on Linux, so every message is out before the exit.
      process.exit(code);
    },
    next: (prefix) => `${prefix}_${++counter}`,
    uuid: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
    version,
    folder: process.cwd(),
    environmentNames: Object.keys(process.env).sort(),
  };
  try {
    if (name !== "startup") await write(init(player));
    await standInScripts[name]?.(player);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    await interruptedResult(player);
  } finally {
    running = undefined;
  }
}

async function playWaiting(): Promise<void> {
  if (running !== undefined) return;
  for (let text = waiting.shift(); text !== undefined; text = waiting.shift()) await play(text);
}

function answer(requestId: unknown, response: Record<string, unknown>): void {
  void write({
    type: "control_response",
    response: { subtype: "success", request_id: requestId, response },
  });
}

function userText(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("");
}

function control(requestId: unknown, request: { subtype?: unknown }): void {
  if (request.subtype === "initialize") {
    answer(requestId, {
      commands: [],
      agents: [],
      output_style: "default",
      available_output_styles: [],
      models: [],
      account: {},
    });
  } else if (request.subtype === "interrupt") {
    answer(requestId, { still_queued: [] });
    if (running !== undefined && !running.deaf) running.controller.abort();
  } else {
    void write({
      type: "control_response",
      response: {
        subtype: "error",
        request_id: requestId,
        error: `The stand-in does not support ${String(request.subtype)}`,
      },
    });
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  let message: { type?: unknown; request_id?: unknown; request?: unknown; message?: unknown };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (message.type === "control_request") {
    control(message.request_id, (message.request ?? {}) as { subtype?: unknown });
  } else if (message.type === "user") {
    waiting.push(userText(message.message));
    void playWaiting();
  }
});
input.on("close", () => process.exit(0));
