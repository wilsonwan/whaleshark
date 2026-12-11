import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import {
  deafScripts,
  finish,
  loginStatusText,
  notInitializedText,
  standInModel,
  standInScriptName,
  standInScripts,
  startModes,
  standInStderrLine,
  startupError,
  threadError,
  unknownThreadText,
  type ClientAnswer,
  type Fields,
  type StandInPlayer,
  type StartMode,
  type ThreadRequest,
} from "./codex-stand-in-scripts.ts";

/**
 * Plays the side of `codex app-server --listen stdio://` that Whaleshark talks to. It is started
 * as `node --disable-sigusr1 codex-stand-in.ts <version> [<login status exit code> | hang] --
 * <the program's arguments>`. The version is printed for `--version`, which hangs for the version
 * `hang` and prints nothing readable for `unreadable`.
 *
 * The threads it made are files in `.codex-stand-in/threads` of the home folder, holding their
 * number of turns, so that a new process can resume one. The first word of the user's message
 * names the script that plays the turn. A script that has to act before any message can arrive
 * is chosen by the file `.codex-stand-in/start` of the home folder, which names one of the start
 * modes and is deleted when a process reads it, so that it changes one start only.
 */
const separator = process.argv.indexOf("--", 2);
const [version = "0.0.0", loginStatus = "0"] = process.argv.slice(
  2,
  separator === -1 ? undefined : separator,
);
const programArguments = separator === -1 ? [] : process.argv.slice(separator + 1);

if (programArguments.includes("--version")) {
  if (version === "hang") {
    setTimeout(() => process.exit(0), 60_000);
    await new Promise(() => {});
  }
  process.stdout.write(version === "unreadable" ? "codex-cli\n" : `codex-cli ${version}\n`);
  process.exit(0);
}

if (programArguments[0] === "login" && programArguments[1] === "status") {
  process.stdout.write(`${loginStatusText}\n`);
  process.stderr.write(`${loginStatusText}\n`);
  if (loginStatus === "hang") {
    setTimeout(() => process.exit(0), 60_000);
    await new Promise(() => {});
  }
  process.exit(Number(loginStatus));
}

if (programArguments[0] !== "app-server") {
  process.stderr.write("codex-stand-in: it plays only app-server, login status and --version\n");
  process.exit(2);
}

const stateFolder = join(process.env.HOME ?? homedir(), ".codex-stand-in");
const threadFolder = join(stateFolder, "threads");
mkdirSync(threadFolder, { recursive: true });

process.stderr.write(`${standInStderrLine}\n`);

const startMode = takeStartMode();

function takeStartMode(): StartMode | undefined {
  const path = join(stateFolder, "start");
  if (!existsSync(path)) return undefined;
  const name = readFileSync(path, "utf8").trim();
  rmSync(path, { force: true });
  return startModes.find((mode) => mode === name);
}

const threadPath = (id: string) => join(threadFolder, id);

function readTurns(id: string): number | undefined {
  try {
    return (JSON.parse(readFileSync(threadPath(id), "utf8")) as { turns: number }).turns;
  } catch {
    return undefined;
  }
}

const saveTurns = (id: string, turns: number) =>
  writeFileSync(threadPath(id), JSON.stringify({ turns }));

const timestamp = 1_700_000_000;
const turnsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `turn-${index + 1}`,
    items: [],
    itemsView: "full",
    status: "completed",
    error: null,
  }));

function threadObject(id: string, turns: number, withTurns: boolean): Fields {
  return {
    id,
    sessionId: id,
    forkedFromId: null,
    parentThreadId: null,
    preview: "",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "legacy",
    modelProvider: "openai",
    model: standInModel,
    reasoningEffort: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    recencyAt: null,
    status: { type: "idle" },
    path: null,
    cwd: process.cwd(),
    cliVersion: version,
    originator: null,
    source: "appServer",
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: withTurns ? turnsOf(turns) : [],
  };
}

function threadAnswer(id: string, turns: number, withTurns: boolean): Fields {
  const policy = startMode === "other-policy" ? "on-request" : "never";
  const sandbox =
    startMode === "other-sandbox"
      ? {
          type: "workspaceWrite",
          writableRoots: [process.cwd()],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        }
      : { type: "dangerFullAccess" };
  return {
    thread: threadObject(id, turns, withTurns),
    model: standInModel,
    modelProvider: "openai",
    serviceTier: null,
    disabledPluginIds: [],
    cwd: process.cwd(),
    instructionSources: [],
    approvalPolicy: policy,
    approvalsReviewer: "user",
    sandbox,
    reasoningEffort: null,
  };
}

process.stdout.on("error", () => process.exit(0));

async function writeLine(line: string): Promise<void> {
  if (process.stdout.destroyed) return;
  if (!process.stdout.write(`${line}\n`)) await once(process.stdout, "drain").catch(() => {});
}

const write = (message: Fields) => writeLine(JSON.stringify(message));

const respond = (id: unknown, result: unknown) => write({ id, result });

const fail = (id: unknown, code: number, message: string) =>
  write({ id, error: { code, message } });

const invalidRequest = -32600;
const methodNotFound = -32601;
const internalError = -32603;
const notInitialized = -32002;

let initializeAnswered = false;
let ready = false;
let client: { name: unknown; title: unknown; experimental: unknown } = {
  name: undefined,
  title: undefined,
  experimental: undefined,
};
const loaded = new Set<string>();
let threadRequest: ThreadRequest | undefined;

interface RunningTurn {
  thread: string;
  turn: string;
  controller: AbortController;
  deaf: boolean;
  over: boolean;
}

let running: RunningTurn | undefined;
let askCount = 0;
const asked = new Map<unknown, (answer: ClientAnswer) => void>();

function initialize(id: unknown, params: Fields): void {
  if (startMode === "startup") {
    void fail(id, internalError, startupError).then(() => process.exit(1));
    return;
  }
  if (startMode === "no-initialize") return;
  const info = (params.clientInfo ?? {}) as Fields;
  const capabilities = (params.capabilities ?? {}) as Fields;
  client = { name: info.name, title: info.title, experimental: capabilities.experimentalApi };
  initializeAnswered = true;
  void respond(id, {
    userAgent: `codex-stand-in/${version}`,
    codexHome: join(process.env.HOME ?? homedir(), ".codex"),
    platformFamily: "unix",
    platformOs: "linux",
  });
}

function openThread(id: unknown, method: ThreadRequest["method"], params: Fields): void {
  if (startMode === "thread-error") {
    void fail(id, internalError, threadError);
    return;
  }
  threadRequest = { method, fields: Object.keys(params).sort(), params };
  if (method === "thread/start") {
    const thread = randomUUID();
    saveTurns(thread, 0);
    loaded.add(thread);
    void respond(id, threadAnswer(thread, 0, false));
    return;
  }
  const thread = params.threadId;
  const turns = typeof thread === "string" ? readTurns(thread) : undefined;
  if (typeof thread !== "string" || turns === undefined) {
    void fail(id, invalidRequest, unknownThreadText(String(thread)));
    return;
  }
  loaded.add(thread);
  void respond(id, threadAnswer(thread, turns, params.excludeTurns !== true));
}

function startTurn(id: unknown, params: Fields): void {
  const thread = params.threadId;
  const input = params.input;
  const first = Array.isArray(input) ? (input[0] as Fields | undefined) : undefined;
  if (typeof thread !== "string" || !loaded.has(thread)) {
    void fail(id, invalidRequest, `thread not found: ${String(thread)}`);
    return;
  }
  if (typeof first?.text !== "string" || threadRequest === undefined) {
    void fail(id, invalidRequest, "Invalid request: input needs a text");
    return;
  }
  if (running !== undefined && !running.over) {
    void fail(id, invalidRequest, "A turn is already running");
    return;
  }
  const prior = readTurns(thread) ?? 0;
  void play(id, thread, `turn-${prior + 1}`, prior, first.text, threadRequest);
}

async function play(
  requestId: unknown,
  thread: string,
  turn: string,
  priorTurns: number,
  text: string,
  request: ThreadRequest,
): Promise<void> {
  const name = standInScriptName(text);
  const deaf = deafScripts.has(name);
  const controller = new AbortController();
  const current: RunningTurn = { thread, turn, controller, deaf, over: false };
  running = current;
  const signal = deaf ? undefined : controller.signal;
  let items = 0;
  const player: StandInPlayer = {
    thread,
    turn,
    folder: process.cwd(),
    priorTurns,
    environmentNames: Object.keys(process.env).sort(),
    programArguments,
    threadRequest: request,
    client,
    write(message) {
      if (message.method === "turn/completed") current.over = true;
      return write(message);
    },
    writeLine,
    notify: (method, params) => player.write({ method, params }),
    itemId: () => `item-${++items}`,
    turnObject: (status, error) => ({
      id: turn,
      clientTurnId: null,
      rootTurnId: null,
      items: [],
      itemsView: "notLoaded",
      status,
      error,
      startedAt: timestamp,
      completedAt: status === "inProgress" ? null : timestamp,
      durationMs: status === "inProgress" ? null : 5,
    }),
    answerTurn() {
      saveTurns(thread, priorTurns + 1);
      return respond(requestId, { turn: player.turnObject("inProgress", null) });
    },
    refuseTurn: (message) => {
      current.over = true;
      return fail(requestId, invalidRequest, message);
    },
    sleep: (ms) => sleep(ms, undefined, signal ? { signal } : {}),
    async waitForFile(file) {
      while (!existsSync(join(stateFolder, file))) await sleep(20);
    },
    exit: (code) => process.exit(code),
    ask(method, params) {
      const id = `ask-${++askCount}`;
      const answer = new Promise<ClientAnswer>((resolve) => asked.set(id, resolve));
      return write({ id, method, params }).then(() => answer);
    },
  };
  try {
    await standInScripts[name]?.(player);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    await finish(player, "interrupted");
  } finally {
    current.over = true;
    if (running === current) running = undefined;
  }
}

function interrupt(id: unknown, params: Fields): void {
  const turn = running;
  if (
    turn === undefined ||
    turn.over ||
    turn.thread !== params.threadId ||
    turn.turn !== params.turnId
  ) {
    void fail(
      id,
      invalidRequest,
      `no turn ${String(params.turnId)} is running in thread ${String(params.threadId)}`,
    );
    return;
  }
  void respond(id, {});
  if (!turn.deaf) turn.controller.abort();
}

function request(id: unknown, method: string, params: Fields): void {
  if (method === "initialize") {
    if (initializeAnswered) void fail(id, invalidRequest, "Already initialized");
    else initialize(id, params);
  } else if (!ready) {
    void fail(id, notInitialized, notInitializedText);
  } else if (method === "thread/start" || method === "thread/resume") {
    openThread(id, method, params);
  } else if (method === "turn/start") {
    startTurn(id, params);
  } else if (method === "turn/interrupt") {
    interrupt(id, params);
  } else {
    void fail(id, methodNotFound, `Method not found: ${method}`);
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  let message: Fields;
  try {
    message = JSON.parse(line) as Fields;
  } catch {
    return;
  }
  const { id, method } = message;
  const params = (message.params ?? {}) as Fields;
  if (method === "initialized" && id === undefined) ready = true;
  else if (typeof method === "string" && id !== undefined) request(id, method, params);
  else if (id !== undefined && method === undefined) {
    asked.get(id)?.(
      "error" in message ? { error: message.error as Fields } : { result: message.result },
    );
    asked.delete(id);
  }
});
input.on("close", () => process.exit(0));
