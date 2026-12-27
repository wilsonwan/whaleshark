import type {
  ClientAnswer,
  Fields,
  StandInPlayer,
  StartMode,
  ThreadRequest,
} from "./codex-stand-in-scripts.ts";

const separator = process.argv.indexOf("--", 2);
const [version = "0.0.0", loginStatus = "0"] = process.argv.slice(
  2,
  separator === -1 ? undefined : separator,
);
const programArguments = separator === -1 ? [] : process.argv.slice(separator + 1);

if (programArguments[0] === "login" && process.env.CODEX_HOME?.endsWith("signed-out"))
  process.exit(1);

if (programArguments.includes('history.persistence="none"')) {
  const { playWriter } = await import("./codex-stand-in-writer.ts");
  await playWriter(programArguments);
  process.exit(0);
}

if (process.env.WHALESHARK_NO_FAST_PATH !== "1") {
  if (programArguments.length === 1 && programArguments[0] === "--version") {
    if (version === "hang") {
      setTimeout(() => process.exit(0), 60_000);
      await new Promise(() => {});
    }
    process.stdout.write(version === "unreadable" ? "codex-cli\n" : `codex-cli ${version}\n`);
    process.exit(0);
  }

  if (
    programArguments.length === 2 &&
    programArguments[0] === "login" &&
    programArguments[1] === "status"
  ) {
    const statusText = "Logged in using ChatGPT as stand-in-secret@example.com";
    process.stdout.write(`${statusText}\n`);
    process.stderr.write(`${statusText}\n`);
    if (loginStatus === "hang") {
      setTimeout(() => process.exit(0), 60_000);
      await new Promise(() => {});
    }
    process.exit(Number(loginStatus));
  }
}

const [
  { createHash, randomUUID },
  { once },
  {
    appendFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    statSync,
    rmSync,
    writeFileSync,
  },
  { homedir },
  { join },
  { createInterface },
  { setTimeout: sleep },
  {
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
    unknownThreadText,
  },
] = await Promise.all([
  import("node:crypto"),
  import("node:events"),
  import("node:fs"),
  import("node:os"),
  import("node:path"),
  import("node:readline"),
  import("node:timers/promises"),
  import("./codex-stand-in-scripts.ts"),
]);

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

let startMode: StartMode | undefined;

function takeStartMode(session: boolean): StartMode | undefined {
  const path = join(stateFolder, "start");
  if (!existsSync(path)) return undefined;
  const name = readFileSync(path, "utf8").trim();
  if (!session && name !== "hang-models" && name !== "fail-models") return;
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
    model: threadRequest?.params.model ?? standInModel,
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

function threadAnswer(id: string, turns: number, withTurns: boolean, params: Fields): Fields {
  const policy = startMode === "other-policy" ? "on-request" : params.approvalPolicy;
  const config = params.config as Fields;
  const sandbox =
    startMode === "other-sandbox" || params.sandbox === "workspace-write"
      ? {
          type: "workspaceWrite",
          writableRoots: config["sandbox_workspace_write.writable_roots"],
          networkAccess: config["sandbox_workspace_write.network_access"],
          excludeTmpdirEnvVar: config["sandbox_workspace_write.exclude_tmpdir_env_var"],
          excludeSlashTmp: config["sandbox_workspace_write.exclude_slash_tmp"],
        }
      : params.sandbox === "read-only" && startMode !== "mode-fallback"
        ? { type: "readOnly", networkAccess: false }
        : { type: "dangerFullAccess" };
  return {
    thread: threadObject(id, turns, withTurns),
    model: threadRequest?.params.model ?? standInModel,
    modelProvider: "openai",
    serviceTier: null,
    disabledPluginIds: [],
    cwd: process.cwd(),
    instructionSources: [],
    approvalPolicy: policy,
    approvalsReviewer: params.approvalsReviewer,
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

const history: string[] = [];
let initialCapabilities: unknown;
const standInSuggestion = "Run the tests";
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
  pending: { params: Fields; answer(): Promise<void> }[];
  script: string;
}

let running: RunningTurn | undefined;
let askCount = 0;
const asked = new Map<unknown, (answer: ClientAnswer) => void>();

function initialize(id: unknown, params: Fields): void {
  initialCapabilities = params.capabilities;
  if (
    process.env.CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED === "1" &&
    existsSync(join(stateFolder, "hang-initialise"))
  ) {
    accountRecord({});
    return;
  }
  startMode = takeStartMode((params.capabilities as Fields | null)?.requiredHumanApproval === true);
  if (startMode === "startup") {
    void fail(id, internalError, startupError).then(() => process.exit(1));
    return;
  }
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

type Server = { url: string; http_headers: { Authorization: string } };
let servers: Record<string, Server> = {};
function startup(threadId: string) {
  if (startMode === "limit-windows")
    void write({
      method: "account/rateLimits/updated",
      params: { rateLimits: { primary: { usedPercent: 25 } } },
    });
  for (const name of Object.keys(servers)) {
    const status =
      startMode === "mcp-failed"
        ? "failed"
        : startMode === "mcp-never" || startMode === "mcp-output-end"
          ? "starting"
          : "ready";
    void write({
      method: "mcpServer/startupStatus/updated",
      params: {
        threadId,
        name,
        status,
        error: status === "failed" ? "private startup diagnostic" : null,
      },
    });
  }
}

function openThread(id: unknown, method: ThreadRequest["method"], params: Fields): void {
  if (startMode === "mode-refused")
    return void fail(id, invalidRequest, "The approval policy is unavailable");
  if (method === "thread/start" && params.ephemeral === true) {
    const thread = randomUUID();
    const answer = threadAnswer(thread, 0, false, params);
    const ephemeral = { ...threadObject(thread, 0, false), ephemeral: true, model: standInModel };
    void respond(id, { ...answer, thread: ephemeral, model: standInModel });
    return;
  }
  const { mcp_servers, ...config } = params.config as Fields;
  if (startMode === "mcp-refused" && mcp_servers)
    return void fail(id, invalidRequest, "MCP server configuration refused");
  if (startMode === "mcp-unrelated" && mcp_servers)
    return void fail(id, internalError, "Invalid response from the MCP server during startup");
  if ((startMode === "mcp-header-refused" && mcp_servers) || startMode === "mcp-twice-refused")
    return void fail(
      id,
      startMode === "mcp-header-refused" ? -32602 : invalidRequest,
      "Invalid http_headers: private configuration value",
    );
  servers = (mcp_servers ?? {}) as Record<string, Server>;
  const reports = Object.entries(servers).map(([name, entry]) => {
    const header = entry.http_headers.Authorization;
    const token = header.slice(7);
    if (
      !header.startsWith("Bearer ") ||
      !token ||
      JSON.stringify([process.argv, process.env]).includes(token)
    )
      process.exit(1);
    if (name !== "whaleshark" && ("tools" in entry || "default_tools_approval_mode" in entry))
      process.exit(1);
    return { name, url: entry.url, digest: createHash("sha256").update(token).digest("hex") };
  });
  if (existsSync(join(stateFolder, "check-models")))
    appendFileSync(join(stateFolder, "check-models"), String(params.model) + "\n");
  threadRequest = {
    method,
    fields: Object.keys(params).sort(),
    params: { ...params, config },
    servers: reports,
  };
  if (method === "thread/start") {
    const thread = randomUUID();
    saveTurns(thread, 0);
    loaded.add(thread);
    startup(thread);
    void respond(id, threadAnswer(thread, 0, false, params));
    return;
  }
  if (existsSync(join(stateFolder, "held")))
    return void fail(id, internalError, "Thread already has an active writer");
  const thread = params.threadId;
  const turns = typeof thread === "string" ? readTurns(thread) : undefined;
  if (typeof thread !== "string" || turns === undefined) {
    void fail(id, invalidRequest, unknownThreadText(String(thread)));
    return;
  }
  loaded.add(thread);
  startup(thread);
  void respond(id, threadAnswer(thread, turns, params.excludeTurns !== true, params));
}

function startTurn(id: unknown, params: Fields, manual = false): void {
  const thread = params.threadId;
  const input = params.input;
  const first = Array.isArray(input) ? (input[0] as Fields | undefined) : undefined;
  if (typeof thread !== "string" || !loaded.has(thread)) {
    void fail(id, invalidRequest, `thread not found: ${String(thread)}`);
    return;
  }
  if (
    (!manual && typeof first?.text !== "string" && first?.type !== "localImage") ||
    threadRequest === undefined
  ) {
    void fail(id, invalidRequest, "Invalid request: input needs a text");
    return;
  }
  if (running !== undefined && !running.over) {
    void fail(id, invalidRequest, "A turn is already running");
    return;
  }
  const prior = readTurns(thread) ?? 0;
  const text = manual ? "manual-compact" : typeof first?.text === "string" ? first.text : "look";
  void play(id, thread, `turn-${prior + 1}`, prior, text, threadRequest, params, manual);
}

async function play(
  requestId: unknown,
  thread: string,
  turn: string,
  priorTurns: number,
  text: string,
  request: ThreadRequest,
  params: Fields,
  manual: boolean,
): Promise<void> {
  const name = text.startsWith("$") ? "skills" : standInScriptName(text);
  if (name === "manual-compact" && !manual)
    return fail(requestId, invalidRequest, "Use thread/compact/start");
  const deaf = deafScripts.has(name);
  const controller = new AbortController();
  const current: RunningTurn = {
    thread,
    turn,
    controller,
    deaf,
    over: false,
    pending: [],
    script: name,
  };
  running = current;
  const signal = deaf ? undefined : controller.signal;
  let items = 0;
  const player: StandInPlayer = {
    thread,
    turn,
    folder: process.cwd(),
    priorTurns,
    params,
    mode: startMode,
    take: () => current.pending.shift(),
    environmentNames: Object.keys(process.env).sort(),
    programArguments,
    threadRequest: request,
    signal: controller.signal,
    access(name) {
      const server = servers[name];
      if (!server) return;
      return { url: server.url, token: server.http_headers.Authorization.slice(7) };
    },
    childThread: (id, parent = thread) => ({
      ...threadObject(id, 0, false),
      sessionId: thread,
      parentThreadId: parent,
      source: {
        subAgent: {
          thread_spawn: {
            parent_thread_id: parent,
            depth: parent === thread ? 1 : 2,
            agent_role: "explorer",
            agent_nickname: null,
            agent_path: null,
          },
        },
      },
    }),
    client,
    write(message) {
      if (
        name === "subagent-ask" &&
        (message.method === "thread/started" || message.method === "turn/started")
      )
        appendFileSync(join(stateFolder, "child-starts"), JSON.stringify(message) + "\n");
      if (message.method === "turn/completed" && (message.params as Fields).threadId === thread)
        current.over = true;
      return write(message);
    },
    writeLine,
    notify: (method, params) => player.write({ method, params }),
    itemId: () => `item-${++items}`,
    leave: (command, ms, end) => leave(thread, `item-${items}`, command, ms, end),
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
      return respond(requestId, manual ? {} : { turn: player.turnObject("inProgress", null) });
    },
    refuseTurn: (message) => {
      current.over = true;
      return fail(requestId, invalidRequest, message);
    },
    sleep: (ms) => sleep(ms, undefined, signal ? { signal } : {}),
    async waitForFile(file) {
      while (!existsSync(join(stateFolder, file))) await player.sleep(20);
    },
    exit: (code) => process.exit(code),
    ask(method, params, id = `ask-${++askCount}`) {
      const answer = new Promise<ClientAnswer>((resolve, reject) => {
        asked.set(id, resolve);
        signal?.addEventListener(
          "abort",
          () => {
            asked.delete(id);
            reject(signal.reason);
          },
          { once: true },
        );
      });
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

interface Terminal {
  thread: string;
  item: string;
  command: string;
  end(status: string): void;
}

const terminals = new Map<string, Terminal>();
let terminalCount = 0;

function leave(
  thread: string,
  item: string,
  command: string,
  ms: number,
  ended: (status: string) => Promise<void>,
): string {
  const id = String(1000 + ++terminalCount);
  const end = (status: string) => {
    clearTimeout(timer);
    terminals.delete(id);
    void ended(status);
  };
  const timer = setTimeout(() => end("completed"), ms);
  terminals.set(id, { thread, item, command, end });
  return id;
}

function backgroundTerminals(id: unknown, action: string, params: Fields): void {
  const own = [...terminals].filter(([, { thread }]) => thread === params.threadId);
  if (action === "list") {
    const data = own.map(([processId, { item: itemId, command }]) => ({
      itemId,
      processId,
      command,
      cwd: process.cwd(),
      osPid: null,
      cpuPercent: null,
      rssKb: null,
    }));
    return void respond(id, { data, nextCursor: null });
  }
  const ending = own.filter(([processId]) => action === "clean" || processId === params.processId);
  void respond(id, action === "clean" ? {} : { terminated: ending.length > 0 });
  for (const [, terminal] of ending) if (terminal.command !== "sleep 600") terminal.end("failed");
}

let skillsReads = 0;

const levels = new Map([
  [standInModel, ["low", "medium", "high"]],
  ["large", ["low", "high"]],
  ["small", []],
  ["hidden", ["high"]],
]);
function validPair(model: unknown, effort: unknown): boolean {
  if (typeof model !== "string" || typeof effort !== "string" || model === "hidden") return false;
  const supported = levels.get(model);
  return supported?.length === 0 ? effort === "none" : supported?.includes(effort) === true;
}

function listModels(id: unknown, params: Fields): void {
  if (!params.cursor)
    appendFileSync(
      join(stateFolder, "listings"),
      JSON.stringify({ pid: process.pid, folder: process.cwd() }) + "\n",
    );
  if (startMode === "hang-models") return;
  if (startMode === "fail-models") return void fail(id, internalError, "Listing failed");
  const model = (model: string, effort: string) => ({
    model,
    displayName: model,
    isDefault: model === standInModel,
    hidden: model === "hidden",
    description: "",
    supportedReasoningEfforts: levels.get(model)!.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort: effort,
    inputModalities: model === "small" ? ["text"] : ["text", "image"],
  });
  void respond(
    id,
    params.cursor === "next"
      ? {
          data: [model("small", "none"), model("large", "low")],
          nextCursor: null,
        }
      : {
          data: [model(standInModel, "medium"), model("hidden", "high")],
          nextCursor: "next",
        },
  );
}

function steer(id: unknown, params: Fields): void {
  const turn = running;
  if (
    !turn ||
    turn.over ||
    turn.turn !== params.expectedTurnId ||
    turn.thread !== params.threadId
  ) {
    void fail(id, invalidRequest, "No such turn");
    return;
  }
  appendFileSync(join(stateFolder, "steers"), "1");
  if (turn.script === "steer-refuse") {
    void fail(id, invalidRequest, "Too late");
    return;
  }
  if (turn.script === "steer-drop") {
    void respond(id, { turnId: turn.turn });
    return;
  }
  turn.pending.push({
    params,
    answer: async () => {
      await respond(id, { turnId: turn.turn });
    },
  });
}

function accountRecord(params: Fields) {
  const folder = process.cwd();
  appendFileSync(
    join(stateFolder, "accounts"),
    JSON.stringify({
      pid: process.pid,
      folder,
      permissions: statSync(folder).mode & 0o777,
      files: readdirSync(folder),
      programArguments,
      history,
      capabilities: initialCapabilities,
      params,
      disabled: process.env.CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED,
    }) + "\n",
  );
}

async function account(id: unknown, method: string, params: Fields) {
  accountRecord(params);
  const path = join(stateFolder, "account");
  const mode = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (mode === "hang") return;
  if (mode === "prompt")
    return write({ id: "request", method: "item/tool/requestUserInput", params: {} });
  if (mode === "fail") return fail(id, internalError, "private account failure");
  if (mode === "malformed") return respond(id, { rateLimits: [] });
  if (mode === "empty")
    return respond(id, {
      rateLimits: { credits: { hasCredits: true, unlimited: false, balance: "400" } },
    });
  if (mode.endsWith("started") || mode === "mcpServer/startupStatus/updated")
    await write({ method: mode, params: {} });
  if (method === "account/rateLimitResetCredit/consume") {
    if (!mode) writeFileSync(join(stateFolder, "spent"), "");
    return respond(id, { outcome: mode || "reset" });
  }
  const spent = existsSync(join(stateFolder, "spent"));
  const rateLimits = {
    limitId: "codex",
    planType: "plus",
    primary: { usedPercent: spent ? 0 : 80, windowDurationMins: 300, resetsAt: 1800000000 },
    secondary: { usedPercent: 20 },
    credits: { hasCredits: true, unlimited: false, balance: "400" },
  };
  return respond(id, {
    rateLimits,
    rateLimitsByLimitId: {
      codex: rateLimits,
      extra: { limitId: "extra", primary: { usedPercent: 30 } },
    },
    rateLimitResetCredits: { availableCount: spent ? 0 : 1 },
    accountId: "private account identifier",
  });
}

function request(id: unknown, method: string, params: Fields): void {
  if (method === "initialize") {
    if (initializeAnswered) void fail(id, invalidRequest, "Already initialized");
    else initialize(id, params);
  } else if (!ready) {
    void fail(id, notInitialized, notInitializedText);
  } else if (
    method === "account/rateLimits/read" ||
    method === "account/rateLimitResetCredit/consume"
  )
    void account(id, method, params);
  else if (method === "thread/unsubscribe") void respond(id, { status: "unsubscribed" });
  else if (method === "thread/list" || method === "thread/read" || method === "thread/turns/list") {
    const thread = JSON.parse(readFileSync(join(stateFolder, "cli"), "utf8")) as Fields;
    if (method === "thread/list" && process.env.UNRELATED_SETTING)
      return void fail(id, invalidRequest, "Unexpected project listing");
    if (method === "thread/list")
      return void respond(id, {
        data: [thread, threadObject("other", 0, false)],
        nextCursor: null,
      });
    if (params.threadId !== thread.id) return void fail(id, invalidRequest, "Unknown thread");
    if (method === "thread/turns/list" && params.cursor === "older")
      return void respond(id, {
        data: [{ id: "t0", items: [{ type: "agentMessage", id: "a0", text: "First reply" }] }],
        nextCursor: null,
      });
    if (method === "thread/turns/list" && thread.oversized && Number(params.limit) > 3)
      return void respond(id, {
        data: [{ output: "x".repeat(16 * 1024 * 1024) }],
        nextCursor: null,
      });
    void respond(
      id,
      method === "thread/read"
        ? { thread }
        : { data: thread.turns, nextCursor: thread.oversized ? "older" : null },
    );
  } else if (method === "model/list") listModels(id, params);
  else if (method === "config/read") {
    if ((params.cwd ?? process.cwd()) !== process.cwd() || params.includeLayers !== true)
      return void fail(id, invalidRequest, "Wrong folder");
    const name = startMode === "mcp-clash" ? "WhaleShark" : "notes";
    const config = {
      mcp_servers: {
        [name]: {
          url: "https://example.invalid",
          http_headers: { Private: "private configuration value" },
        },
      },
    };
    void respond(id, {
      config,
      origins: {},
      layers: [{ config, name: { type: "user" }, version: "1" }],
    });
  } else if (method === "mcpServerStatus/list") {
    const name = String(params.serverName);
    if (!loaded.has(String(params.threadId)) || !servers[name])
      return void respond(id, { data: [] });
    if (startMode === "mcp-output-end") return void process.stdout.end();
    if (startMode === "mcp-never") return;
    void respond(id, {
      data: [
        {
          name,
          httpUrl: servers[name].url,
          runtimeStatus: "connected",
          authStatus: "unsupported",
          tools: {},
          resources: [],
          resourceTemplates: [],
        },
      ],
      nextCursor: null,
    });
  } else if (method === "skills/list") {
    skillsReads++;
    const skills = (skillsReads === 3 ? ["changed"] : ["example", "changed"]).map((name) => ({
      name,
      description: "A skill",
      enabled: name === "example" || skillsReads > 1,
      scope: "repo",
      path: join(process.cwd(), ".agents/skills", name, "SKILL.md"),
    }));
    const path = join(process.cwd(), ".agents/skills/temporary/SKILL.md");
    if (existsSync(path))
      skills.push({
        name: "temporary",
        description: "A skill",
        enabled: true,
        scope: "repo",
        path,
      });
    void respond(id, { data: [{ cwd: process.cwd(), skills }] });
  } else if (method === "turn/steer") steer(id, params);
  else if (method === "thread/settings/update") {
    if (startMode === "switch-refused")
      return void fail(id, invalidRequest, "The approval policy is unavailable");
    if (startMode === "switch-exit") process.exit(1);
    if (threadRequest) Object.assign(threadRequest.params, params);
    void respond(id, {});
    const model = threadRequest?.params.model ?? standInModel;
    const threadSettings = {
      approvalPolicy: params.approvalPolicy,
      approvalsReviewer:
        startMode === "switch-fallback"
          ? params.approvalsReviewer === "user"
            ? "auto_review"
            : "user"
          : params.approvalsReviewer,
      sandboxPolicy: params.sandboxPolicy,
      model,
      cwd: process.cwd(),
      modelProvider: "openai",
      collaborationMode: { mode: "default", settings: { model } },
    };
    void write({
      method: "thread/settings/updated",
      params: { threadId: params.threadId, threadSettings },
    });
  } else if (method === "turn/settings/update") {
    if (startMode === "live-model") {
      if (
        !running ||
        running.over ||
        params.threadId !== running.thread ||
        params.turnId !== running.turn
      )
        void respond(id, { status: "targetUnavailable" });
      else if (!validPair(params.model, params.effort))
        void fail(id, invalidRequest, "Cannot switch models");
      else void respond(id, { status: "applied" });
    } else if (startMode === "refuse-model") void fail(id, invalidRequest, "Cannot switch models");
    else
      void fail(
        id,
        invalidRequest,
        "turn settings updates require the step_model_switching feature",
      );
  } else if (method === "thread/compact/start") startTurn(id, params, true);
  else if (method === "thread/start" || method === "thread/resume") {
    openThread(id, method, params);
  } else if (method === "turn/start") {
    startTurn(id, params);
  } else if (method === "turn/interrupt") {
    interrupt(id, params);
  } else if (method.startsWith("thread/backgroundTerminals/")) {
    backgroundTerminals(id, method.slice("thread/backgroundTerminals/".length), params);
  } else if (method === "thread/sample") {
    if ((initialCapabilities as Fields | null)?.experimentalApi !== true)
      return void fail(id, invalidRequest, "thread/sample requires experimentalApi capability");
    void respond(id, {
      sourceTurnId: params.expectedTurnId,
      responseId: "stand-in-sample",
      text: standInSuggestion,
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
    });
  } else if (method === "thread/sample/cancel") {
    void respond(id, {});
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
  if (typeof method === "string" && history.length < 8) history.push(method);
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
