import type { inspectServers, StandInOutcome, StandInPlayer } from "./acp-stand-in-scripts.ts";

const [version = "0.0.0", signIn = "0", capabilityList = "none", ...hookArgs] =
  process.argv.slice(2);

if (process.env.WHALESHARK_NO_FAST_PATH !== "1") {
  if (hookArgs.length === 1 && hookArgs[0] === "--version") {
    process.stdout.write(`${version}\n`);
    if (version === "hang") await new Promise(() => setTimeout(() => process.exit(0), 60_000));
    process.exit(0);
  }

  if (hookArgs.length === 2 && hookArgs[0] === "login" && hookArgs[1] === "--status") {
    if (signIn === "hang") await new Promise(() => setTimeout(() => process.exit(0), 60_000));
    process.stdout.write("Signed in as stand-in-secret@example.com\n", () =>
      process.exit(Number(signIn)),
    );
    await new Promise(() => {});
  }
}

const [
  { once },
  {
    appendFileSync,
    watch,
    unlinkSync,
    statSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    writeFileSync,
  },
  { homedir },
  { join },
] = await Promise.all([
  import("node:events"),
  import("node:fs"),
  import("node:os"),
  import("node:path"),
]);

const listedSession = join(process.env.XDG_DATA_HOME ?? homedir(), "listed-session");
const sessionsFolder = join(process.env.HOME ?? homedir(), ".acp-stand-in");
const safeId = (id: string) => /^stand-in-session-[1-9]\d*$/u.test(id);

function turnsOf(sessionId: string): number | undefined {
  try {
    return Number(readFileSync(join(sessionsFolder, sessionId), "utf8"));
  } catch {
    return undefined;
  }
}

if (
  process.env.WHALESHARK_NO_FAST_PATH !== "1" &&
  hookArgs.length === 2 &&
  (hookArgs[0] === "forget" || hookArgs[0] === "forget-stand-in-title") &&
  safeId(hookArgs[1] ?? "")
) {
  const id = hookArgs[1] as string;
  if (hookArgs[0] === "forget" && turnsOf(id) !== 0) process.exit(1);
  unlinkSync(join(sessionsFolder, id));
  process.exit(0);
}

if (hookArgs[0] === "--headless") {
  const { playQuota } = await import("./acp-stand-in-quota.ts");
  await playQuota(hookArgs, signIn !== "1");
  process.exit(process.exitCode ?? 0);
}

if (hookArgs[0] === "usage") {
  const folder = process.cwd();
  if (
    hookArgs.length !== 2 ||
    hookArgs[1] !== "--json" ||
    readdirSync(folder).length ||
    statSync(folder).mode & 0o077
  )
    process.exit(2);
  const reply = readFileSync(join(homedir(), "quota"));
  appendFileSync(
    join(homedir(), "quota-reads"),
    JSON.stringify({ pid: process.pid, folder }) + "\n",
  );
  if (reply.toString() === "hold")
    await signalFile("release", new AbortController().signal, homedir());
  if (reply.toString() === "fail") process.exit(1);
  if (reply.toString().startsWith("fail:")) {
    process.stdout.write(reply.subarray(5), () => process.exit(1));
    await new Promise(() => {});
  }
  if (reply.toString().startsWith("stderr:")) {
    process.stderr.write(reply.subarray(7));
    process.stdout.write('{"plan":null,"windows":[{"id":"a","label":"A","percentUsed":0}]}');
  } else process.stdout.write(reply);
  await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
  await new Promise<void>((resolve) => process.stderr.write("", () => resolve()));
  process.exit(0);
}

const [
  { LineSplitter },
  { setTimeout: sleep },
  {
    askRequestId,
    inspectServers: inspectAcpServers,
    playTitle,
    authErrorText,
    deafScripts,
    modeRefusedText,
    standInScriptName,
    standInCommands,
    copilotCommands,
    standInScripts,
    standInSessionId,
    startScripts,
    startupErrorText,
    trustPermission,
    writeRequestId,
  },
] = await Promise.all([
  import("./line-splitter.ts"),
  import("node:timers/promises"),
  import("./acp-stand-in-scripts.ts"),
]);

const capabilities = new Set(capabilityList.split(","));
const grok = hookArgs[0] === "agent" && hookArgs.at(-1) === "stdio";
const full = grok && hookArgs[1] === "--always-approve";
const copilot = hookArgs[0] === "--acp";
const agy = hookArgs[0] === "acp";
const check = (agy || copilot || grok) && capabilities.has("check");

if (hookArgs.includes("--version")) {
  if (hookArgs.includes("--acp") || hookArgs.includes("agent")) process.exit(1);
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

const conversation = check || capabilities.has("conversation");
const listing = [...capabilities].find((value) => value.startsWith("listing-"))?.slice(8);
if (hookArgs[0] === "conversations") {
  const id = hookArgs[3] ?? "";
  writeFileSync(join(homedir(), "cleanup-args"), JSON.stringify(hookArgs));
  if (
    hookArgs.length !== 4 ||
    hookArgs[1] !== "clean" ||
    hookArgs[2] !== "--yes" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(id)
  )
    process.exit(2);
  if (listing === "hang-clean") await untilReleased(join(homedir(), "release-clean"));
  if (listing === "record" && !existsSync(join(homedir(), "exited"))) process.exit(2);
  const path = join(sessionsFolder, id);
  if (listing === "absent" && existsSync(path)) unlinkSync(path);
  if (
    !existsSync(path) ||
    listing === "wrong-id" ||
    listing === "wrong-code" ||
    listing === "extra"
  ) {
    const missing = listing === "wrong-id" ? crypto.randomUUID() : id;
    process.stderr.write(
      'Error: conversation "' + missing + '" not found\n' + (listing === "extra" ? "failed" : ""),
      () => process.exit(listing === "wrong-code" ? 2 : 1),
    );
    await new Promise(() => {});
  }
  unlinkSync(path);
  process.exit(0);
}
if (hookArgs[0] === "forget" || hookArgs[0] === "forget-stand-in-title") {
  const id = hookArgs[1] ?? "";
  if (!safeId(id) || (hookArgs[0] === "forget" && turnsOf(id) !== 0)) process.exit(1);
  unlinkSync(join(sessionsFolder, id));
  process.exit(0);
}
const startFile = join(process.cwd(), "stand-in-script");
const releaseFile = join(process.cwd(), "release");
const [named] = existsSync(startFile) ? readFileSync(startFile, "utf8").trim().split(/\s+/u) : [];
const title = hookArgs.includes("--isolated-title")
  ? ([...capabilities].find((value) => value.startsWith("title-"))?.slice(6) ?? "normal")
  : undefined;
const startScript =
  title ?? listing ?? (named !== undefined && startScripts.has(named) ? named : undefined);
const retired =
  process.env.STAND_IN_FIRST_MODEL === "retire" && existsSync(join(sessionsFolder, "ready"));
let selected = agy ? "gemini-4-neon" : startScript === "priced" ? "gpt-5.6-sol" : "one";
if (copilot && hookArgs.includes("--agent")) selected = "three";
if (retired) selected = "replacement";
if (existsSync(join(sessionsFolder, "resume-two"))) selected = "two";
if (grok && hookArgs.includes("--model")) selected = hookArgs[hookArgs.indexOf("--model") + 1]!;
function defaultLevel(model: string) {
  return agy ? "high" : (copilot || grok) && model === "two" ? "medium" : "low";
}
function levelSelector() {
  return agy ? "thought_level" : copilot || grok ? "reasoning_effort" : "effort-" + selected;
}
const modelSelector = agy || copilot || grok ? "model" : "engine";
const retiredLevel =
  process.env.STAND_IN_FIRST_MODEL === "level" && existsSync(join(sessionsFolder, "ready"));
let contextTier = "default";
let level = retiredLevel ? "medium" : defaultLevel(selected);
let authenticated = false;
const savedLogin = join(sessionsFolder, "signed-in");
const persist = process.env.STAND_IN_LOGIN?.startsWith("save-");
const login = persist
  ? existsSync(savedLogin)
    ? process.env.STAND_IN_LOGIN?.slice(5)
    : "required"
  : process.env.STAND_IN_LOGIN;
const ids = agy
  ? ["gemini-4-neon", "claude-sonnet-5-5", ...Array.from({ length: 6 }, (_, i) => "fixture-" + i)]
  : [
      ...(process.env.STAND_IN_FIRST_MODEL === "alternate" ||
      (process.env.STAND_IN_FIRST_MODEL === "legacy" && existsSync(join(sessionsFolder, "ready")))
        ? ["extra"]
        : []),
      ...(startScript === "priced" ? [selected] : []),
      retired ? "replacement" : "one",
      "two",
      "three",
      "four",
      ...(copilot ? ["auto"] : []),
      ...(grok && check ? ["test-model"] : []),
    ];
function modelState() {
  const choices = ids.map((value) => ({
    value,
    name: "Model " + value,
    description: "This is " + value,
  }));
  return [
    {
      id: listing === "moved-selector" && selected !== "one" ? "changed" : modelSelector,
      type: "select",
      category: "model",
      name: "Model",
      currentValue: startScript === "wrong-model" ? "one" : selected,
      options:
        agy || copilot || grok || startScript === "flat"
          ? choices
          : [0, 2].map((index) => ({
              group: String(index),
              name: "Group",
              options: choices.slice(index, index + 2),
            })),
    },
    ...(selected === "four"
      ? []
      : [
          {
            id: levelSelector(),
            type: "select",
            category: "thought_level",
            name: "Thinking",
            currentValue: level,
            options: [
              ...(retiredLevel ? [] : ["low"]),
              "medium",
              "high",
              ...(agy && (startScript !== "target-level" || selected === "claude-sonnet-5-5")
                ? ["xhigh"]
                : []),
              ...(startScript === "invalid-level" ? ["bad\nlevel"] : []),
            ].map((value) => ({ value, name: value })),
          },
        ]),
    ...(grok
      ? [
          {
            id: "fast",
            type: "select",
            category: "other",
            name: "Fast",
            currentValue: "false",
            options: ["false", "true"].map((value) => ({ value, name: value })),
          },
        ]
      : []),
  ];
}

function signalFile(file: string, signal: AbortSignal, folder = process.cwd()) {
  return new Promise<void>((resolve, reject) => {
    const path = join(folder, file);
    const watcher = watch(folder, check);
    function check() {
      if (!signal.aborted && !existsSync(path)) return;
      watcher.close();
      signal.removeEventListener("abort", check);
      if (signal.aborted) reject(new Cancelled());
      else resolve();
    }
    signal.addEventListener("abort", check);
    check();
  });
}

const modes = [
  { id: "default", name: "Default" },
  { id: "accept-edits", name: "Accept edits" },
  ...(startScript === "modes-without-auto" || capabilities.has("no-auto")
    ? []
    : [{ id: "auto", name: "Auto" }]),
  { id: "plan", name: "Plan" },
];

function modeState(): Record<string, unknown> {
  if (process.env.STAND_IN_MODES === "none") return {};
  if (copilot) {
    const currentModeId = modeSet ?? agentId;
    const availableModes = ["Agent", "Plan", "Autopilot"]
      .map((name) => ({ name, id: modeUri(name.toLowerCase()) }))
      .filter(({ id }) => id !== agentId || startScript !== "autopilot");
    const modes = { currentModeId, availableModes };
    if (startScript === "no-config") return { modes };
    const permissions = {
      id: "allow_all",
      name: "Permissions",
      category: "permissions",
      type: startScript === "not-select" ? "boolean" : "select",
      currentValue: allowAll,
      options: [
        { value: "off", name: "Manual" },
        { value: "auto", name: "Assisted" },
        { value: "on", name: "Allow All" },
      ].filter(
        ({ value }) =>
          !(startScript === "modes-without-auto" && value === "auto") &&
          !(startScript === "no-on" && value === "on") &&
          !(startScript === "no-off" && value === "off"),
      ),
    };
    const policy =
      startScript === "missing" || (startScript === "missing-selected" && currentModeId === agentId)
        ? []
        : startScript === "duplicate"
          ? [permissions, permissions]
          : [permissions];
    if (startScript === "no-mode") return { configOptions: policy };
    const selector = {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: startScript === "mismatch" ? modeUri("plan") : currentModeId,
      options: availableModes.map(({ id, name }) => ({ value: id, name })),
    };
    return {
      modes,
      configOptions: [
        ...(capabilities.has("modes-only") ? [] : [selector]),
        ...modelState().map((option, index) =>
          conversation
            ? option
            : {
                ...option,
                id: index ? "reasoning_effort" : "model",
                currentValue: index ? "medium" : corrected ? "two" : "unlisted",
              },
        ),
        ...policy,
        ...(["sandbox", "sandbox-off"].includes(startScript ?? "")
          ? [
              {
                ...permissions,
                id: "sandbox",
                currentValue: startScript === "sandbox" ? "on" : "off",
              },
            ]
          : []),
        ...(corrected || conversation
          ? [
              {
                id: "contextTier",
                category: "other",
                type: "select",
                name: "Context",
                currentValue: contextTier,
                options: [
                  { value: "default", name: "200K" },
                  { value: "long_context", name: "936K" },
                ],
              },
            ]
          : []),
      ],
    };
  }
  const state: Record<string, unknown> = {
    modes: { currentModeId: modeSet ?? "default", availableModes: modes },
  };
  if (process.env.STAND_IN_FIRST_MODEL === "legacy")
    state.models = {
      currentModelId: selected,
      availableModels: ids.map((modelId) => ({ modelId, name: modelId })),
    };
  if (!capabilities.has("modes-only")) {
    state.configOptions = [
      ...((agy || grok || conversation) &&
      !existsSync(join(sessionsFolder, "missing-selector")) &&
      startScript !== "no-model" &&
      (process.env.STAND_IN_FIRST_MODEL !== "later" || existsSync(join(sessionsFolder, "ready"))) &&
      process.env.STAND_IN_FIRST_MODEL !== "empty"
        ? modelState()
        : []),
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

function createSession(): string {
  mkdirSync(sessionsFolder, { recursive: true });
  for (let number = readdirSync(sessionsFolder).length + 1; ; number++) {
    const id =
      listing === "upper-id"
        ? "abcdef12-3456-7890-abcd-0123456789ab".toUpperCase()
        : listing === "compact-id"
          ? crypto.randomUUID().replaceAll("-", "")
          : agy && listing !== "bad-id"
            ? crypto.randomUUID()
            : standInSessionId(number);
    try {
      writeFileSync(join(sessionsFolder, id), copilot ? "" : "0", { flag: "wx" });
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
const modeUri = (name: string) => "https://agentclientprotocol.com/protocol/session-modes#" + name;
const agentId = modeUri("agent");
let corrected = false;
const confirmationScript = startScript?.replace(/^on-/u, "");
let allowAll =
  startScript === "start-auto"
    ? "auto"
    : startScript === "start-on" || startScript?.startsWith("on-")
      ? "on"
      : "off";
let modeSet = copilot
  ? startScript?.startsWith("autopilot")
    ? modeUri("autopilot")
    : startScript === "plan" || startScript === "missing-selected"
      ? modeUri("plan")
      : agentId
  : agy
    ? startScript === "mode-refused"
      ? "auto"
      : "default"
    : undefined;
let interactive = !copilot;
let initializeParams: unknown;
let projectConfig: unknown;
let handover: ReturnType<typeof inspectServers>;
let settings: unknown;

function reportTitle(event: string, extra: Record<string, unknown> = {}) {
  if (!title) return;
  const report = {
    event,
    pid: process.pid,
    folder: process.cwd(),
    mode: modeSet ?? null,
    authenticated,
    args: hookArgs,
    model: selected,
    level: selected === "four" ? null : level,
    settings,
    mcpServers: handover?.report.names ?? [],
    deleted: event === "delete",
    ...extra,
  };
  appendFileSync(join(homedir(), "title-calls"), JSON.stringify(report) + "\n");
}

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

async function play(
  id: unknown,
  sessionId: string,
  message: string,
  blocks: Record<string, unknown>[],
): Promise<void> {
  const name =
    !interactive &&
    (check || message === "ask" || message === "question" || message.startsWith("copilot-"))
      ? "unavailable"
      : check
        ? grok
          ? capabilities.has("pricing") || (full && capabilities.has("full-pricing"))
            ? "grok-pricing"
            : "grok-check"
          : "check"
        : conversation && message === "/compact" && startScript !== "no-compact"
          ? startScript === "limit-compact"
            ? "limit-stop"
            : "compact"
          : conversation && message.startsWith("/")
            ? "commands"
            : conversation && !message
              ? "look"
              : grok && capabilities.has("usage")
                ? "grok-usage"
                : standInScriptName(message);
  const deaf = deafScripts.has(name);
  const cancel = new AbortController();
  const turn: Running = { sessionId, cancel, deaf, script: name };
  running = turn;
  if (agy && capabilities.has("record-model"))
    appendFileSync(join(homedir(), "prompt-models"), selected + "\n");
  const turns = turnsOf(sessionId) ?? 0;
  if (copilot && turns === 0) writeFileSync(join(sessionsFolder, sessionId), "0");
  const signal = deaf ? undefined : cancel.signal;
  const after: (() => Promise<void>)[] = [];
  let calls = 0;
  const player: StandInPlayer = {
    sessionId,
    handover,
    signal: cancel.signal,
    prompt: message,
    blocks,
    model: () =>
      (hookArgs.includes("--agent") ? hookArgs[hookArgs.indexOf("--agent") + 1] + " " : "") +
      selected +
      " " +
      (selected === "four" ? "none" : level),
    advance: (step) => signalFile("step-" + step, cancel.signal),
    permission: () => allowAll,
    async reroute() {
      corrected = true;
      selected = "three";
      level = "low";
      await player.update({
        sessionUpdate: "config_option_update",
        configOptions: modeState().configOptions,
      });
    },
    turns,
    words: message.trim().split(/\s+/u).slice(1),
    folder: process.cwd(),
    args: hookArgs,
    environmentNames: Object.keys(process.env).sort(),
    initialize: initializeParams,
    projectConfig,
    async changeMode(mode) {
      modeSet = copilot ? modeUri(mode) : mode;
      const confirmed = new Promise<void>((resolve) => {
        turn.restored = resolve;
      });
      await player.update({ sessionUpdate: "current_mode_update", currentModeId: modeSet });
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
    if (title) {
      reportTitle("prompt", { prompt: message });
      if (title === "level-change") level = "high";
      if (title === "normal" || title === "level-change")
        await player.update({
          sessionUpdate: "config_option_update",
          configOptions: modeState().configOptions,
        });
      outcome = await playTitle(title, player, reportTitle, () =>
        signalFile("release-title", cancel.signal, homedir()),
      );
    } else outcome = (await standInScripts[name]?.(player)) ?? { stopReason: "end_turn" };
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    outcome = { stopReason: "cancelled" };
  }
  if (cancel.signal.aborted && message !== "grok-usage after-cancel")
    outcome = { stopReason: "cancelled", ...("usage" in outcome && { usage: outcome.usage }) };
  if (name === "steer-keep" && cancel.signal.aborted && kept) await sayKept(sessionId);
  running = undefined;
  writeFileSync(join(sessionsFolder, sessionId), String(turns + 1));
  await ("error" in outcome
    ? write({ jsonrpc: "2.0", id, error: outcome.error })
    : respond(id, outcome));
  if (copilot && !turns && !corrected && !capabilities.has("modes-only") && !conversation) {
    corrected = true;
    await notify(sessionId, {
      sessionUpdate: "config_option_update",
      configOptions: modeState().configOptions,
    });
  }
  for (const run of after) await run();
}

async function replay(sessionId: string): Promise<void> {
  const turns = turnsOf(sessionId) ?? 0;
  if (conversation)
    for (const update of [
      {
        sessionUpdate: "usage_update",
        used: 87,
        size: 100,
        cost: { currency: "USD", amount: 999 },
      },
      { sessionUpdate: "compaction_update", compactionId: "old", status: "completed" },
      {
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name: "old", description: "Old" }],
      },
    ])
      await notify(sessionId, update);
  for (let turn = 1; turn <= turns; turn++) {
    const chunk = (kind: string, text: string, messageId?: string) =>
      write({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: kind, messageId, content: { type: "text", text } },
        },
      });
    if (existsSync(listedSession)) {
      await chunk("user_message_chunk", "Earlier ", "user" + turn);
      await chunk("user_message_chunk", `message ${turn}` + "x".repeat(40000), "user" + turn);
      for (let i = 0; i < 12; i++)
        await notify(sessionId, {
          sessionUpdate: "user_message_chunk",
          messageId: "user" + turn,
          content: { type: "image", data: "AA==", mimeType: "image/png" },
        });
      await chunk("user_message_chunk", "end", "user" + turn);
      const toolCallId = "edit" + turn;
      await notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        kind: "edit",
        title: "Edit",
        status: "in_progress",
      });
      await chunk("agent_message_chunk", "Earlier ");
      await chunk("agent_message_chunk", `reply ${turn}`);
      await notify(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: [{ type: "diff", path: "chart.txt", oldText: "low", newText: "high" }],
      });
    } else {
      await chunk("user_message_chunk", `Earlier message ${turn}`);
      await chunk("agent_message_chunk", `Earlier reply ${turn}`);
    }
  }
}

type Params = Record<string, unknown> | undefined;

async function opened(id: unknown, sessionId: string, params: Params, fresh: boolean) {
  const script =
    fresh && capabilities.has("new-auto") && !full
      ? "start-auto"
      : (fresh && !full && capabilities.has("auto-refused")) ||
          capabilities.has(fresh ? "new-plan" : "resume-plan") ||
          (fresh &&
            ((capabilities.has("first-plan") && sessionId === standInSessionId(1)) ||
              (capabilities.has("second-plan") && sessionId === standInSessionId(2))))
        ? "start-plan"
        : startScript;
  const meta = params?._meta as Params;
  const groups = (meta?.["x.ai/hooks"] as Params)?.SessionStart;
  const ids =
    Array.isArray(groups) && groups.length === 1
      ? (groups[0] as Params)?.hookCallbackIds
      : undefined;
  const callback = Array.isArray(ids) && ids.length === 1 ? ids[0] : undefined;
  if (typeof callback !== "string" || !/^[0-9a-f]{48}$/u.test(callback))
    return fail(id, -32602, "Invalid registration");
  const after =
    script === "start-drift" ||
    script === "start-drift-back" ||
    script === "start-plan-budget" ||
    script === "start-auto-late" ||
    script === "start-auto-after" ||
    script === "start-after" ||
    script === "start-late" ||
    script === "start-missing";
  const currentModeId = script?.startsWith("start-plan-")
    ? "plan"
    : script?.startsWith("start-ask-")
      ? "ask"
      : "default";
  const reply = () =>
    respond(id, {
      ...(fresh && { sessionId }),
      configOptions: modelState(),
      ...(script === "start-plan-both" && {
        configOptions: [
          {
            id: "permission",
            category: "mode",
            type: "select",
            currentValue: "plan",
            options: [{ value: "default", name: "Agent" }],
          },
        ],
      }),
      ...(script === "start-wrong-reply" && { sessionId: "other" }),
      modes: {
        currentModeId,
        availableModes: script?.endsWith("-reply") ? [] : [{ id: "default", name: "Agent" }],
      },
    });
  if (after) await reply();
  if (script === "start-drift" || script === "start-drift-back") {
    await notify(sessionId, { sessionUpdate: "current_mode_update", currentModeId: "plan" });
    await notify(script === "start-drift" ? "other" : sessionId, {
      sessionUpdate: "current_mode_update",
      currentModeId: "default",
    });
  }
  if (script === "start-plan-budget") await untilReleased(releaseFile + "-start");
  if (script === "start-missing") return;
  if (script === "start-auto-late") await untilReleased(releaseFile + "-new");
  if (script === "start-late") await untilReleased();
  if (
    !meta ||
    (full
      ? "autoMode" in meta || "yoloMode" in meta
      : meta.autoMode !== false || meta.yoloMode !== false)
  )
    return fail(id, -32602, "Invalid policy metadata");
  const mode = script?.slice(6) ?? "";
  const event = (permissionMode: string) =>
    JSON.stringify({
      jsonrpc: "2.0",
      method: "_x.ai/hooks/event",
      params: {
        hookCallbackId: script === "start-callback" ? "other" : callback,
        hookEventName: "session_start",
        sessionId: script === "start-session" ? "other" : sessionId,
        permissionMode: script === "start-malformed" ? null : permissionMode,
        source: fresh || script === "start-default-new" ? "new" : "load",
      },
    });
  if (script === "start-auto-trust") {
    await writeLine(event("auto"));
    await ask("session/request_permission", {
      ...trustPermission(sessionId, process.cwd()),
      _meta: { requestId: id },
    });
    return reply();
  }
  if (script === "start-plan-held" || script === "start-bypassPermissions-held") {
    await writeLine(event(script === "start-plan-held" ? "plan" : "bypassPermissions"));
    await write({ jsonrpc: "2.0", method: "_x.ai/mcp_initialized", params: {} });
    return;
  }
  if (script === "start-oversize" || script === "start-limit") {
    const line = event("default");
    const bytes = 16 * 1024 * 1024 + Number(script === "start-oversize");
    const prefix = line.slice(0, -1) + ',"padding":"é';
    await writeLine(prefix.padEnd(bytes - 3, "a") + '"}');
    return reply();
  }
  await writeLine(
    script === "start-auto-differing"
      ? event("auto") + "\n" + event("default")
      : script === "start-differing"
        ? event("default") + "\n" + event("auto")
        : event(
            script === "start-auto-late" || script === "start-auto-after"
              ? "auto"
              : ["auto", "plan", "bypassPermissions", "default", "unknown"].includes(mode)
                ? mode
                : full &&
                    (fresh ? !capabilities.has("new-default") : capabilities.has("resume-bypass"))
                  ? "bypassPermissions"
                  : "default",
          ),
  );
  if (script === "start-eof") {
    process.stdout.end();
    return;
  }
  if (!after) await reply();
}

function knownSession(params: Params): string | undefined {
  const id = params?.sessionId;
  return typeof id === "string" && turnsOf(id) !== undefined ? id : undefined;
}

async function untilReleased(file = releaseFile): Promise<void> {
  while (!existsSync(file)) await sleep(20);
}

const notify = (sessionId: string, update: object) =>
  write({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
let kept: string | undefined;
let steers = 0;
async function sayKept(sessionId: string) {
  await notify(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: kept },
  });
}
async function concurrent(
  id: unknown,
  sessionId: string,
  message: string,
  token: unknown,
  turn: Running,
) {
  if (turn.script === "steer-keep") {
    kept = message;
    return;
  }
  if (message === "refuse") return fail(id, -32602, "Not accepted");
  const number = ++steers;
  const signal = turn.cancel.signal;
  await notify(sessionId, {
    sessionUpdate: "user_message_chunk",
    content: { type: "text", text: message },
  });
  const receipt = async () => {
    await signalFile("take-" + number, signal);
    for (let i = 0; i < 2; i++) await notify(sessionId, { sessionUpdate: "accepted", token });
  };
  const answer = async () => {
    await signalFile("answer-" + number, signal);
    await respond(id, { stopReason: "end_turn" });
  };
  await Promise.allSettled([receipt(), answer()]);
}

async function handle(id: unknown, method: string, params: Params): Promise<void> {
  if (grok && existsSync(join(homedir(), "models"))) {
    appendFileSync(
      join(homedir(), "model-reads"),
      JSON.stringify({ method, pid: process.pid }) + "\n",
    );
    if (listing === "hold") return;
    if (listing === "oversize") {
      process.stdout.write("x".repeat(16 * 1024 * 1024 + 1) + "\n");
      return;
    }
  }
  if (startScript === "mute-later" && prompted && method !== "session/prompt") return;
  if (method === "session/new" || method === "session/resume" || method === "session/load") {
    projectConfig = (params?._meta as Params)?.projectConfig;
    handover = inspectAcpServers(method, params?.mcpServers, process.argv, process.env);
    if (!handover) return fail(id, -32602, "Invalid servers");
    if (title) {
      const { cwd, mcpServers: _, ...rest } = params ?? {};
      if (cwd !== process.cwd()) return fail(id, -32602, "Invalid folder");
      settings = rest;
      reportTitle("new");
    }
  }
  if (method === "initialize") {
    if (startScript === "auth-initialize") return fail(id, -32000, "agent message");
    initializeParams = params;
    reportTitle("initialize");
    if (title === "early-question")
      reportTitle("question", { answer: await ask("elicitation/create", { requestId: id }) });
    const client = params?.clientCapabilities as Params;
    const meta = client?._meta as Params;
    interactive = !copilot || (meta?.["github.com/copilot"] as Params)?.interactive === true;
    if (startScript === "startup") {
      await fail(id, -32603, startupErrorText);
      process.exit(1);
    }
    await respond(id, {
      ...(grok && {
        _meta: {
          defaultAuthMethodId: startScript === "auth-other" ? "other" : "cached_token",
          modelState: existsSync(join(homedir(), "models"))
            ? JSON.parse(readFileSync(join(homedir(), "models"), "utf8"))
            : {
                currentModelId: "one",
                availableModels: ids.map((modelId) => ({
                  modelId,
                  name: "Model " + modelId,
                  _meta: {
                    supportsReasoningEffort: modelId !== "four",
                    reasoningEfforts: ["low", "medium", "high"].map((value) => ({
                      value,
                      label: value.toUpperCase(),
                      default: value === defaultLevel(modelId),
                    })),
                  },
                })),
              },
        },
      }),
      protocolVersion: startScript === "version2" ? 2 : 1,
      agentCapabilities: {
        ...(grok &&
          startScript !== "start-unadvertised" && {
            _meta: { "x.ai/hooks": { blockingEvents: [] } },
          }),
        loadSession: capabilities.has("load") || (agy && existsSync(listedSession)),
        promptCapabilities: {
          image: capabilities.has("image") && startScript !== "no-image",
          audio: capabilities.has("audio"),
          embeddedContext: false,
        },
        mcpCapabilities: { http: capabilities.has("http"), sse: false },
        sessionCapabilities:
          agy && capabilities.has("resume") && capabilities.has("close")
            ? { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} }
            : {
                ...(existsSync(listedSession) ||
                listing === "retained" ||
                listing === "private" ||
                listing === "cursor"
                  ? { list: {} }
                  : {}),
                ...(!agy && capabilities.has("delete") && startScript !== "no-delete"
                  ? { delete: {} }
                  : {}),
                ...(capabilities.has("resume") || existsSync(join(sessionsFolder, "resume-update"))
                  ? { resume: {} }
                  : {}),
                ...(capabilities.has("close") || capabilities.has("deaf-close")
                  ? { close: {} }
                  : {}),
              },
      },
      authMethods:
        login === "required" ||
        login === "stored" ||
        grok ||
        startScript?.startsWith("auth-") ||
        listing === "auth-meta"
          ? Array.from(
              {
                length:
                  startScript === "auth-missing" ? 0 : startScript === "auth-duplicate" ? 2 : 1,
              },
              () => ({
                id: grok ? "cached_token" : "silent",
                name: "Stored",
                ...(startScript === "auth-terminal" && { type: "terminal" }),
              }),
            )
          : [],
      agentInfo: { name: "stand-in", version },
    });
  } else if (method === "session/list") {
    const file = listedSession;
    if (existsSync(file))
      return respond(id, { sessions: [JSON.parse(readFileSync(file, "utf8"))] });
    if (capabilities.has("added-session")) {
      const marker = join(homedir(), "listed");
      if (!params?.cursor)
        return respond(id, { sessions: [{ sessionId: "first" }], nextCursor: "later" });
      if (params.cursor !== "later") return fail(id, -32602, "Invalid cursor");
      const added = existsSync(marker);
      writeFileSync(marker, "");
      return respond(id, {
        sessions: [{ sessionId: "second" }, ...(added ? [{ sessionId: "new" }] : [])],
      });
    }
    await respond(id, {
      sessions: startScript === "retained" ? [{ sessionId: "retained" }] : [],
      ...(listing === "cursor" && { nextCursor: "more" }),
    });
  } else if (method === "session/delete") {
    const sessionId = knownSession(params);
    if (startScript === "hang-delete" || listing === "hang-delete") {
      writeFileSync(join(sessionsFolder, "deleting"), "");
      return;
    }
    if (
      !sessionId ||
      !safeId(sessionId) ||
      agy ||
      !capabilities.has("delete") ||
      startScript === "refuse-delete"
    )
      return sessionNotFound(id);
    unlinkSync(join(sessionsFolder, sessionId));
    reportTitle("delete");
    if (listing === "question-on-delete") {
      const reply = (await ask("elicitation/create", { sessionId })) as Params;
      if (reply?.action !== "cancel") writeFileSync(join(sessionsFolder, "answered"), "");
    }
    await respond(id, listing === "bad-delete" ? [] : {});
  } else if (method === "authenticate") {
    if (login === "stored") return fail(id, -32602, "Already signed in");
    if (startScript === "auth-required") return fail(id, -32000, authErrorText);
    if (startScript === "auth-refused") return fail(id, -32602, "Refused");
    authenticated = params?.methodId === "silent";
    if (authenticated && persist) {
      mkdirSync(sessionsFolder, { recursive: true });
      writeFileSync(savedLogin, "");
    }
    if (
      (startScript === "auth-meta" || listing === "auth-meta") &&
      (!authenticated || JSON.stringify(params?._meta) !== '{"headless":true}')
    )
      return fail(id, -32602, "Wrong metadata");
    await respond(id, {});
  } else if (method === "session/new") {
    if (process.env.STAND_IN_FIRST_MODEL === "broken" && existsSync(join(sessionsFolder, "ready")))
      return fail(id, -32603, "Unavailable");
    if (
      (login === "required" && !authenticated) ||
      (login === "environment" && !process.env.STAND_IN_KEY)
    )
      return fail(id, -32000, authErrorText);
    if (startScript === "end-handover") {
      process.stdout.end();
      return;
    }
    if ((startScript === "auth-meta" || listing === "auth-meta") && !authenticated)
      return fail(id, -32000, authErrorText);
    if (startScript === "silent") return;
    if (startScript === "auth") return fail(id, -32000, authErrorText);
    if (startScript === "held-open") await untilReleased();
    if (
      listing &&
      (params?.cwd !== process.cwd() ||
        (statSync(process.cwd()).mode & 0o777) !== 0o700 ||
        readdirSync(process.cwd()).length ||
        JSON.stringify(params?.mcpServers) !== "[]" ||
        (listing === "private" && !authenticated))
    )
      return fail(id, -32000, authErrorText);
    if (listing === "unsafe") return respond(id, { sessionId: "--all", ...modeState() });
    const sessionId = createSession();
    if (startScript === "start-question")
      await ask("elicitation/create", {
        requestId: id,
        message: "Choose",
        mode: "form",
        requestedSchema: { type: "object", properties: { note: { type: "string" } } },
      });
    const skipTrust =
      process.env.STAND_IN_NO_PROJECT_TRUST &&
      existsSync(join(process.cwd(), ".github", "mcp.json"));
    if (
      startScript === "trust-ask" ||
      (check && !agy && !skipTrust) ||
      title === "early-permission"
    ) {
      const trust = trustPermission(sessionId, process.cwd());
      if (process.env.STAND_IN_USAGE) {
        Object.assign(trust.toolCall.rawInput, {
          login: "made-up-login",
          padding: "x".repeat(700),
        });
        for (const option of trust.options) option.name = "private-option";
      }
      const answer = await ask("session/request_permission", {
        ...trust,
        _meta: { requestId: id },
      });
      reportTitle("permission", { answer });
    }
    if (title === "opening-tool")
      await notify(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "early",
        title: "Unexpected tool",
      });
    if (title === "early-drift") {
      const result = { sessionId, ...modeState() };
      selected = "three";
      const update = {
        sessionUpdate: "config_option_update",
        configOptions: modeState().configOptions,
      };
      return writeLine(
        JSON.stringify({ jsonrpc: "2.0", id, result }) +
          "\n" +
          JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId, update },
          }),
      );
    }
    if (grok) return opened(id, sessionId, params, true);
    await respond(id, { sessionId, ...modeState() });
    if (conversation && startScript !== "no-commands")
      await notify(sessionId, {
        sessionUpdate: "available_commands_update",
        availableCommands:
          startScript === "bad-commands" ? {} : copilot ? copilotCommands : standInCommands,
      });
  } else if (method === "session/resume" || method === "session/load") {
    const sessionId = knownSession(params);
    if (startScript === "auth") return fail(id, -32000, authErrorText);
    if (sessionId === undefined) return sessionNotFound(id);
    if (copilot && method === "session/load" && !statSync(join(sessionsFolder, sessionId)).size)
      return sessionNotFound(id);
    if (check && !agy)
      await ask("session/request_permission", {
        ...trustPermission(sessionId, process.cwd()),
        _meta: { requestId: id },
      });
    if (existsSync(join(sessionsFolder, "retired-model"))) selected = "gone";
    if (method === "session/load") {
      const lock = join(homedir(), "held-session");
      if (existsSync(lock) && statSync(lock).size)
        return fail(id, -32000, "Session is locked by another process");
      if (existsSync(listedSession)) writeFileSync(join(homedir(), "loaded-session"), sessionId);
      if (startScript === "held-open") await untilReleased();
      await replay(sessionId);

      if (existsSync(join(sessionsFolder, "retired-thinking"))) {
        selected = "two";
        level = "gone";
      }
    }
    if (existsSync(join(sessionsFolder, "update-only"))) {
      await notify(sessionId, {
        sessionUpdate: "config_option_update",
        configOptions: modelState(),
      });
      const state = modeState();
      delete state.configOptions;
      return respond(id, state);
    }
    if (grok) return opened(id, sessionId, params, false);
    await respond(id, modeState());
  } else if (method === "session/set_model" && process.env.STAND_IN_FIRST_MODEL === "legacy") {
    selected = String(params?.modelId);
    await respond(id, {});
  } else if (method === "session/set_mode" || method === "session/set_config_option") {
    const sessionId = knownSession(params);
    if (sessionId === undefined) return sessionNotFound(id);
    if (
      (agy || grok || conversation) &&
      params?.configId !== "allow_all" &&
      params?.configId !== "mode" &&
      method === "session/set_config_option"
    ) {
      if (listing === "trust-ask") writeFileSync(join(sessionsFolder, "inspected"), "");
      if (listing === "inspect-wait") {
        writeFileSync(join(sessionsFolder, "inspecting"), "");
        return;
      }
      if (startScript === "hang-model") return;
      if (startScript === "end-model") {
        process.stdout.end();
        return;
      }
      if (startScript === "held-model") await untilReleased();
      const replay = agy && (startScript === "late-level" || startScript === "late-model");
      if (replay && params?.configId === (startScript === "late-level" ? "thought_level" : "model"))
        await notify(sessionId, {
          sessionUpdate: "config_option_update",
          configOptions: modeState().configOptions,
        });
      const value = String(params?.value);
      if (
        params?.configId === "contextTier" &&
        copilot &&
        ["default", "long_context"].includes(value)
      ) {
        if (startScript === "refuse-tier") return fail(id, -32602, "Tier refused");
        if (startScript === "tier-policy") allowAll = "on";
        contextTier = value;
      } else if (params?.configId === modelSelector && ids.includes(value)) {
        if (value === "one" && startScript === "restore-fails")
          return fail(id, -32602, "Cannot restore");
        if (startScript !== "unconfirmed") selected = value;
        level = defaultLevel(selected);
      } else if (
        params?.configId === levelSelector() &&
        startScript !== "refuse-level" &&
        startScript !== "restore-fails"
      )
        level = value;
      else return fail(id, -32602, "Unavailable");
      if (startScript === "model-drift") modeSet = copilot ? modeUri("plan") : "plan";
      if (startScript === "missing-mode-reply") modeSet = "auto";
      const configOptions: Record<string, unknown>[] = grok
        ? modelState()
        : (modeState().configOptions as Record<string, unknown>[]).filter(
            (row) => startScript !== "missing-mode-reply" || row.id !== "mode",
          );
      const permissionDrift = () =>
        configOptions.map((row) => (row.id === "allow_all" ? { ...row, currentValue: "on" } : row));
      const wrongLevel = () =>
        configOptions.map((row) =>
          row.id === levelSelector() && (value === "medium" || value === "two")
            ? { ...row, currentValue: agy ? "low" : "high" }
            : row,
        );
      const drift = [...configOptions, { id: "mode", category: "mode", currentValue: "plan" }];
      if (grok && startScript === "model-mode-update")
        await notify(sessionId, { sessionUpdate: "config_option_update", configOptions: drift });
      if (
        !replay &&
        (!grok || startScript === "wrong-level-update" || startScript === "wrong-level-reply")
      )
        await notify(sessionId, {
          sessionUpdate: "config_option_update",
          configOptions:
            startScript === "model-permission-update"
              ? permissionDrift()
              : startScript === "wrong-level-update"
                ? wrongLevel()
                : configOptions,
        });
      if (startScript === "reply-policy")
        configOptions.push({ id: "toolPermission", currentValue: "strict" });
      await respond(id, {
        configOptions:
          startScript === "model-mode-reply" || capabilities.has("model-mode-reply")
            ? drift
            : startScript === "model-permission-reply"
              ? permissionDrift()
              : startScript === "wrong-level-reply"
                ? wrongLevel()
                : configOptions,
      });
      return;
    }
    if (startScript === "mode-refused") return fail(id, -32602, modeRefusedText);
    if (startScript === "held-switch") await untilReleased();
    if (copilot && params?.configId === "allow_all") {
      if (check)
        await notify(sessionId, {
          sessionUpdate: "config_option_update",
          configOptions: modeState().configOptions,
        });
      if (confirmationScript !== "unconfirmed") allowAll = String(params.value);
    } else modeSet = String(params?.modeId ?? params?.value);
    if (startScript === "reset-level") level = "high";
    if (startScript === "reset-model") selected = "gemini-4-neon";
    const update = (change: object) =>
      write({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: change } });
    if (method === "session/set_mode") {
      if (grok && startScript === "start-plan-wrong")
        return respond(id, { modes: { currentModeId: "ask" } });
      if (grok && (startScript === "start-plan-delayed" || startScript === "start-plan-budget"))
        await untilReleased();
      if (grok && startScript?.endsWith("-silent")) return respond(id, {});
      if (grok && startScript?.endsWith("-confirm"))
        return respond(id, { modes: { currentModeId: modeSet } });
      await respond(id, copilot ? modeState() : {});
      await update({ sessionUpdate: "current_mode_update", currentModeId: modeSet });
    } else {
      const { configOptions } = modeState();
      if (confirmationScript === "update-only" || confirmationScript === "unconfirmed") {
        await respond(id, {});
        return update({ sessionUpdate: "config_option_update", configOptions });
      }
      if (confirmationScript !== "reply-only" && startScript !== "late-model")
        await update({ sessionUpdate: "config_option_update", configOptions });
      if (copilot && startScript === "mode-error" && allowAll === "auto")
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
    const lock = join(homedir(), "held-prompt");
    if (existsSync(lock) && statSync(lock).size)
      return fail(id, -32000, "Authentication required: Session is locked by another process");
    if (
      ["later", "legacy", "broken", "retire", "level"].includes(
        process.env.STAND_IN_FIRST_MODEL ?? "",
      )
    )
      writeFileSync(join(sessionsFolder, "ready"), "");
    prompted = true;
    const sessionId = knownSession(params);
    if (sessionId === undefined) return sessionNotFound(id);
    const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
    const message = blocks
      .map((block: { text?: unknown }) => (typeof block?.text === "string" ? block.text : ""))
      .join("");
    if (conversation && running)
      return concurrent(id, sessionId, message, (params?._meta as Params)?.receipt, running);
    void play(id, sessionId, message, blocks);
  } else if (method === "session/close") {
    if (knownSession(params) === undefined) return sessionNotFound(id);
    if (agy && listing === "record")
      writeFileSync(join(homedir(), "closed"), String(params?.sessionId));
    if (listing === "close-timeout" || listing === "close-held") {
      writeFileSync(join(homedir(), "closing"), "");
      if (listing === "close-timeout") return;
      await untilReleased(join(homedir(), "finish-close"));
    }
    if (!capabilities.has("deaf-close")) await respond(id, listing === "bad-close" ? [] : {});
  } else {
    await fail(id, -32601, `The stand-in does not know ${method}`);
  }
}

function receive(line: string) {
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
      reportTitle("cancel");
      running.cancel.abort();
    }
  } else if (message.id !== undefined) {
    const open = requests.get(message.id);
    requests.delete(message.id);
    if (message.error === undefined) open?.resolve(message.result);
    else open?.reject(message.error);
  }
}
const input = new LineSplitter(
  16 * 1024 * 1024,
  receive,
  () => process.exit(1),
  (part) => Buffer.byteLength(part),
);
process.stdin.setEncoding("utf8").on("data", (text: string) => input.push(text));
if (agy && listing === "record") {
  process.once("SIGTERM", () => process.exit(0));
  process.once("exit", () => writeFileSync(join(homedir(), "exited"), ""));
}
if (startScript === "start-hold-exit") {
  process.on("SIGTERM", () => writeFileSync(join(process.cwd(), "closing"), ""));
  void untilReleased().then(() => process.exit(0));
} else process.stdin.on("end", () => process.exit(0));
