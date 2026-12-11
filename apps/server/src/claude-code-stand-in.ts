import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import {
  deafScripts,
  init,
  interruptedResult,
  lingerScripts,
  standInScriptName,
  standInScripts,
  type StandInPlayer,
} from "./claude-code-stand-in-scripts.ts";

const authStatuses = ["signed-in", "signed-out", "unreadable", "hang"];
const [version = "0.0.0", ...afterVersion] = process.argv.slice(2);
const authStatus =
  afterVersion[0] !== undefined && authStatuses.includes(afterVersion[0])
    ? afterVersion[0]
    : "signed-in";
const sdkArguments = authStatus === afterVersion[0] ? afterVersion.slice(1) : afterVersion;

if (sdkArguments.includes("--version")) {
  process.stdout.write(`${version} (Claude Code)\n`);
  process.exit(0);
}

if (sdkArguments[0] === "auth" && sdkArguments[1] === "status") {
  answerAuthStatus();
  // The rest of the stand-in must not run: its input closing would end the process first.
  await new Promise(() => {});
}

function answerAuthStatus(): void {
  if (authStatus === "hang") {
    setTimeout(() => process.exit(0), 60_000);
  } else if (authStatus === "signed-out") {
    process.stdout.write(`${JSON.stringify({ loggedIn: false })}\n`, () => process.exit(1));
  } else if (authStatus === "unreadable") {
    process.stdout.write("Claude Code could not say who is signed in\n", () => process.exit(0));
  } else {
    const account = {
      loggedIn: true,
      email: "stand-in-secret@example.com",
      orgName: "Stand-in secret org",
    };
    process.stdout.write(`${JSON.stringify(account)}\n`, () => process.exit(0));
  }
}

/** The Agent SDK writes an option as `--name=value`. */
function argumentValue(flag: string): string | undefined {
  const joined = sdkArguments.find((argument) => argument.startsWith(`${flag}=`));
  if (joined !== undefined) return joined.slice(flag.length + 1);
  const index = sdkArguments.indexOf(flag);
  return index === -1 ? undefined : sdkArguments[index + 1];
}

const resumed = argumentValue("--resume");
const conversation = resumed ?? argumentValue("--session-id") ?? "stand-in-session";
const recordFolder = join(process.env.HOME ?? homedir(), ".claude-stand-in");
const recordPath = join(recordFolder, conversation);

if (resumed !== undefined && !existsSync(recordPath)) {
  process.stderr.write(`No conversation found with session ID: ${resumed}\n`);
  process.exit(1);
}

let lingering = false;
let inputClosed = false;
process.stdout.on("error", () => {
  if (!lingering) process.exit(0);
});

let counter = 0;
let running: { controller: AbortController; deaf: boolean } | undefined;
const waiting: string[] = [];

async function writeLine(line: string): Promise<void> {
  if (process.stdout.destroyed) return;
  if (!process.stdout.write(`${line}\n`)) await once(process.stdout, "drain").catch(() => {});
}

const write = (message: unknown) => writeLine(JSON.stringify(message));

async function play(text: string): Promise<void> {
  const name = standInScriptName(text);
  const controller = new AbortController();
  const deaf = deafScripts.has(name);
  lingering = lingerScripts.has(name);
  if (name !== "startup") {
    mkdirSync(recordFolder, { recursive: true });
    writeFileSync(recordPath, "");
  }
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
    conversation,
    resumed,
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
    lingering = false;
    if (inputClosed) process.exit(0);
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
input.on("close", () => {
  inputClosed = true;
  if (!lingering) process.exit(0);
});
