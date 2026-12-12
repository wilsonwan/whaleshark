import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import {
  askRequestId,
  authErrorText,
  deafScripts,
  modeRefusedText,
  standInScriptName,
  standInScripts,
  standInSessionId,
  startScripts,
  startupErrorText,
  trustPermission,
  writeRequestId,
  type StandInOutcome,
  type StandInPlayer,
} from "./acp-stand-in-scripts.ts";

const [version = "0.0.0", signIn = "0", capabilityList = "none", ...hookArgs] =
  process.argv.slice(2);
const capabilities = new Set(capabilityList.split(","));
const copilot = hookArgs[0] === "--acp";
const check = copilot && capabilities.has("check");

if (hookArgs.includes("--version")) {
  if (hookArgs.includes("--acp")) process.exit(1);
  process.stdout.write(`${version}\n`);
  if (version === "hang") await new Promise(() => setTimeout(() => process.exit(0), 60_000));
  process.exit(0);
}

if (hookArgs[0] === "login" && hookArgs[1] === "--status") {
  if (signIn === "hang") await new Promise(() => setTimeout(() => process.exit(0), 60_000));
  process.stdout.write("Signed in as stand-in-secret@example.com\n", () =>
    process.exit(Number(signIn)),
  );
  await new Promise(() => {});
}

const sessionsFolder = join(process.env.HOME ?? homedir(), ".acp-stand-in");
const startFile = join(process.cwd(), "stand-in-script");
const releaseFile = join(process.cwd(), "release");
const named = existsSync(startFile) ? readFileSync(startFile, "utf8").trim().split(/\s+/u)[0] : "";
const startScript = named !== undefined && startScripts.has(named) ? named : undefined;

const modes = [
  { id: "default", name: "Default" },
  { id: "accept-edits", name: "Accept edits" },
  ...(startScript === "modes-without-auto" ? [] : [{ id: "auto", name: "Auto" }]),
  { id: "plan", name: "Plan" },
];

function modeState(): Record<string, unknown> {
  if (copilot) {
    const currentModeId = modeSet ?? "interactive";
    const availableModes = [
      "interactive",
      "plan",
      "autopilot",
      ...(capabilities.has("judge") && startScript !== "modes-without-auto" ? ["assisted"] : []),
    ]
      .filter((id) => id !== "interactive" || startScript !== "autopilot")
      .map((id) => ({ id, name: id }));
    const modes = { currentModeId, availableModes };
    if (startScript === "no-config") return { modes };
    const policy = ["sandbox", "allow_all"].map((id) => ({
      id,
      name: id,
      type: "select",
      category: "permissions",
      options: ["off", "on"].map((value) => ({ value, name: value })),
      currentValue:
        id === "sandbox" &&
        (startScript === "sandbox" ||
          (startScript === "sandbox-selected" && currentModeId === "interactive"))
          ? "on"
          : "off",
    }));
    if (
      startScript === "unknown-sandbox" ||
      (startScript === "missing-selected" && currentModeId === "interactive")
    )
      policy.shift();
    if (startScript === "no-mode") return { configOptions: policy };
    const selector = {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: startScript === "mismatch" ? "plan" : currentModeId,
      options: availableModes.map(({ id, name }) => ({ value: id, name })),
    };
    return {
      modes,
      configOptions: capabilities.has("modes-only") ? policy : [selector, ...policy],
    };
  }
  const state: Record<string, unknown> = {
    modes: { currentModeId: modeSet ?? "default", availableModes: modes },
  };
  if (!capabilities.has("modes-only")) {
    state.configOptions = [
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: modeSet ?? "default",
        options: modes.map(({ id, name }) => ({ value: id, name })),
      },
    ];
  }
  return state;
}

function turnsOf(sessionId: string): number | undefined {
  try {
    return Number(readFileSync(join(sessionsFolder, sessionId), "utf8"));
  } catch {
    return undefined;
  }
}

function createSession(): string {
  mkdirSync(sessionsFolder, { recursive: true });
  for (let number = readdirSync(sessionsFolder).length + 1; ; number++) {
    const id = standInSessionId(number);
    try {
      writeFileSync(join(sessionsFolder, id), "0", { flag: "wx" });
      return id;
    } catch {
      continue;
    }
  }
}

async function writeLine(line: string): Promise<void> {
  if (process.stdout.destroyed) return;
  if (!process.stdout.write(`${line}\n`)) await once(process.stdout, "drain").catch(() => {});
}

const write = (message: unknown) => writeLine(JSON.stringify(message));

const respond = (id: unknown, result: unknown) => write({ jsonrpc: "2.0", id, result });

const fail = (id: unknown, code: number, message: string) =>
  write({ jsonrpc: "2.0", id, error: { code, message } });

const sessionNotFound = (id: unknown) => fail(id, -32002, "Resource not found");

class Cancelled extends Error {}

interface Running {
  sessionId: string;
  cancel: AbortController;
  deaf: boolean;
  script: string;
  restored?: () => void;
}

let running: Running | undefined;
let prompted = false;
let modeSet = copilot
  ? startScript === "autopilot"
    ? "autopilot"
    : startScript === "plan" ||
        startScript === "sandbox-selected" ||
        startScript === "missing-selected"
      ? "plan"
      : "interactive"
  : undefined;
let interactive = !copilot;
let initializeParams: unknown;
let projectConfig: unknown;
let counter = 0;
const requests = new Map<
  unknown,
  { resolve: (result: unknown) => void; reject: (error: unknown) => void }
>();

async function ask(method: string, params: unknown, withdraw = false): Promise<unknown> {
  const id = method === "fs/write_text_file" ? writeRequestId : `${askRequestId}-${++counter}`;
  const answer = new Promise<unknown>((resolve, reject) => requests.set(id, { resolve, reject }));
  void write({ jsonrpc: "2.0", id, method, params });
  if (withdraw && startScript === "held-withdraw") await untilReleased();
  if (withdraw)
    void write({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: id } });
  return answer;
}

async function play(id: unknown, sessionId: string, message: string): Promise<void> {
  const name =
    !interactive &&
    (check || message === "ask" || message === "question" || message.startsWith("copilot-"))
      ? "unavailable"
      : check
        ? "check"
        : standInScriptName(message);
  const deaf = deafScripts.has(name);
  const cancel = new AbortController();
  const turn: Running = { sessionId, cancel, deaf, script: name };
  running = turn;
  const turns = turnsOf(sessionId) ?? 0;
  const signal = deaf ? undefined : cancel.signal;
  const after: (() => Promise<void>)[] = [];
  let calls = 0;
  const player: StandInPlayer = {
    sessionId,
    turns,
    words: message.trim().split(/\s+/u).slice(1),
    folder: process.cwd(),
    args: hookArgs,
    environmentNames: Object.keys(process.env).sort(),
    initialize: initializeParams,
    projectConfig,
    async changeMode(mode) {
      modeSet = mode;
      const confirmed = new Promise<void>((resolve) => {
        turn.restored = resolve;
      });
      await player.update({ sessionUpdate: "current_mode_update", currentModeId: mode });
      await confirmed;
    },
    mode: () => modeSet,
    write,
    writeLine,
    update: (update, session = sessionId) =>
      write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: session, update } }),
    sleep: (ms) =>
      sleep(ms, undefined, signal ? { signal } : {}).then(
        () => {},
        () => {
          throw new Cancelled();
        },
      ),
    request: ask,
    callId: () => `call_${++calls}`,
    after: (run) => {
      after.push(run);
    },
    exit: (code) =>
      new Promise<never>(() => {
        process.stdout.write("", () => process.exit(code));
      }),
  };
  let outcome: StandInOutcome;
  try {
    outcome = (await standInScripts[name]?.(player)) ?? { stopReason: "end_turn" };
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    outcome = { stopReason: "cancelled" };
  }
  if (cancel.signal.aborted) outcome = { stopReason: "cancelled" };
  running = undefined;
  writeFileSync(join(sessionsFolder, sessionId), String(turns + 1));
  await ("error" in outcome
    ? fail(id, outcome.error.code, outcome.error.message)
    : respond(id, outcome));
  for (const run of after) await run();
}

async function replay(sessionId: string): Promise<void> {
  const turns = turnsOf(sessionId) ?? 0;
  for (let turn = 1; turn <= turns; turn++) {
    const chunk = (kind: string, text: string) =>
      write({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: kind, content: { type: "text", text } } },
      });
    await chunk("user_message_chunk", `Earlier message ${turn}`);
    await chunk("agent_message_chunk", `Earlier reply ${turn}`);
  }
}

type Params = Record<string, unknown> | undefined;

function knownSession(params: Params): string | undefined {
  const id = params?.sessionId;
  return typeof id === "string" && turnsOf(id) !== undefined ? id : undefined;
}

async function untilReleased(): Promise<void> {
  while (!existsSync(releaseFile)) await sleep(20);
}

async function handle(id: unknown, method: string, params: Params): Promise<void> {
  if (startScript === "mute-later" && prompted && method !== "session/prompt") return;
  if (method === "session/new" || method === "session/resume" || method === "session/load") {
    projectConfig = (params?._meta as Params)?.projectConfig;
  }
  if (method === "initialize") {
    initializeParams = params;
    const client = params?.clientCapabilities as Params;
    const meta = client?._meta as Params;
    interactive = !copilot || (meta?.["github.com/copilot"] as Params)?.interactive === true;
    if (startScript === "startup") {
      await fail(id, -32603, startupErrorText);
      process.exit(1);
    }
    await respond(id, {
      protocolVersion: startScript === "version2" ? 2 : 1,
      agentCapabilities: {
        loadSession: capabilities.has("load"),
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: false, sse: false },
        sessionCapabilities: {
          ...(capabilities.has("resume") ? { resume: {} } : {}),
          ...(capabilities.has("close") || capabilities.has("deaf-close") ? { close: {} } : {}),
        },
      },
      authMethods: [],
      agentInfo: { name: "stand-in", version },
    });
  } else if (method === "authenticate") {
    await respond(id, {});
  } else if (method === "session/new") {
    if (startScript === "silent") return;
    if (startScript === "auth") return fail(id, -32000, authErrorText);
    if (startScript === "held-open") await untilReleased();
    const sessionId = createSession();
    if (startScript === "trust-ask" || check) {
      await ask("session/request_permission", {
        ...trustPermission(sessionId, process.cwd()),
        _meta: { requestId: id },
      });
    }
    await respond(id, { sessionId, ...modeState() });
  } else if (method === "session/resume" || method === "session/load") {
    const sessionId = knownSession(params);
    if (startScript === "auth") return fail(id, -32000, authErrorText);
    if (sessionId === undefined) return sessionNotFound(id);
    if (check)
      await ask("session/request_permission", {
        ...trustPermission(sessionId, process.cwd()),
        _meta: { requestId: id },
      });
    if (method === "session/load") await replay(sessionId);
    await respond(id, modeState());
  } else if (method === "session/set_mode" || method === "session/set_config_option") {
    const sessionId = knownSession(params);
    if (sessionId === undefined) return sessionNotFound(id);
    if (startScript === "mode-refused") return fail(id, -32602, modeRefusedText);
    if (startScript === "held-switch") await untilReleased();
    modeSet = String(params?.modeId ?? params?.value);
    const update = (change: object) =>
      write({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: change } });
    if (method === "session/set_mode") {
      await respond(id, copilot ? modeState() : {});
      await update({ sessionUpdate: "current_mode_update", currentModeId: modeSet });
    } else {
      const { configOptions } = modeState();
      await update({ sessionUpdate: "config_option_update", configOptions });
      if (startScript === "mode-error" && modeSet === "assisted")
        return fail(id, -32603, startupErrorText);
      await respond(id, { configOptions });
    }
    if (running?.script === "slow") {
      await update({
        sessionUpdate: "agent_message_chunk",
        messageId: "mode",
        content: { type: "text", text: modeSet },
      });
    }
    running?.restored?.();
  } else if (method === "session/prompt") {
    prompted = true;
    const sessionId = knownSession(params);
    if (sessionId === undefined) return sessionNotFound(id);
    const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
    const message = blocks
      .map((block: { text?: unknown }) => (typeof block?.text === "string" ? block.text : ""))
      .join("");
    void play(id, sessionId, message);
  } else if (method === "session/close") {
    if (knownSession(params) === undefined) return sessionNotFound(id);
    if (!capabilities.has("deaf-close")) await respond(id, {});
  } else {
    await fail(id, -32601, `The stand-in does not know ${method}`);
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  let message: {
    id?: unknown;
    method?: unknown;
    params?: Params;
    result?: unknown;
    error?: unknown;
  };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (typeof message.method === "string") {
    if (message.id !== undefined) void handle(message.id, message.method, message.params);
    else if (message.method === "session/cancel" && running !== undefined && !running.deaf) {
      running.cancel.abort();
    }
  } else if (message.id !== undefined) {
    const open = requests.get(message.id);
    requests.delete(message.id);
    if (message.error === undefined) open?.resolve(message.result);
    else open?.reject(message.error);
  }
});
input.on("close", () => process.exit(0));
