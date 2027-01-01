import { testTitle } from "../apps/server/src/test-title.ts";
import { digest, loadExtension, playTools } from "./pi-stand-in-tools.ts";
import { fstatSync, closeSync } from "node:fs";
import type { FakeTools } from "../apps/server/src/fake-tool-scripts.ts";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  statSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

type RecordData = Record<string, unknown>;
const send = (type: string, data: RecordData = {}) =>
  process.stdout.write(JSON.stringify({ type, ...data }) + "\n");
const update = (type: string, data: RecordData = {}) =>
  send("message_update", { assistantMessageEvent: { type, contentIndex: 0, ...data } });
const result = (text: string) => ({ content: [{ type: "text", text }] });
const settle = (aborted = false) => send("agent_settled", { aborted });

function message(...texts: string[]) {
  send("message_start", { message: { role: "assistant" } });
  texts.forEach((text, contentIndex) => {
    update("text_start", { contentIndex });
    update("text_delta", { contentIndex, delta: text });
    update("text_end", { contentIndex, content: text });
  });
  send("message_end", {
    message: {
      role: "assistant",
      stopReason: "stop",
      content: texts.map((text) => ({ type: "text", text })),
    },
  });
}

function tool(name: string, args: RecordData, text: string, failed = false) {
  const base = { toolName: name, toolCallId: name };
  update("toolcall_start", { id: name, toolName: name });
  update("toolcall_delta", { delta: JSON.stringify(args) });
  update("toolcall_end", { toolCall: { id: name, name, arguments: args, type: "toolCall" } });
  send("tool_execution_start", { ...base, args });
  send("tool_execution_update", { ...base, args, partialResult: result("working") });
  send("tool_execution_end", {
    ...base,
    isError: failed,
    result: {
      ...result(text),
      ...(name === "bash" && { structuredContent: { exit_code: failed ? 1 : 0 } }),
    },
  });
}

function questions(script: string) {
  const select = { method: "select", title: "Colour", options: ["Blue", "Green"] };
  switch (script) {
    case "ask":
      return [
        select,
        { method: "confirm", title: "Continue?", message: "Check the colour." },
        { method: "input", title: "Name", placeholder: "Your name" },
        { method: "editor", title: "Notes", prefill: "A first draft" },
      ];
    case "ask-timeout":
      return [{ ...select, timeout: 2000 }];
    case "ask-many":
      return [{ ...select, options: Array.from({ length: 20 }, (_, i) => String(i)) }];
    case "ask-flood":
      return Array.from({ length: 17 }, (_, i) => ({ method: "input", title: "Name " + (i + 1) }));
    default:
      return [];
  }
}

function ask(script: string, hold = false) {
  const dialogs = questions(script);
  const replies = new Map<string, string>();
  const ids = dialogs.map((_, i) => "question-" + i);
  if (script === "ask")
    send("extension_ui_request", {
      method: "setStatus",
      statusKey: "progress",
      statusText: "Awaiting feedback",
    });
  dialogs.forEach((dialog, i) => send("extension_ui_request", { ...dialog, id: ids[i] }));
  let expired = false;
  const timer =
    script === "ask-timeout"
      ? setTimeout(() => {
          expired = true;
          message("unanswered");
          if (!hold) settle();
        }, 2000)
      : undefined;
  return {
    stop: () => clearTimeout(timer),
    reply(record: RecordData) {
      if (expired) return;
      const id = String(record.id);
      if (!ids.includes(id) || replies.has(id)) throw new Error("Unexpected dialog response");
      replies.set(id, record.cancelled ? "cancelled" : String(record.confirmed ?? record.value));
      if (replies.size !== ids.length) return;
      clearTimeout(timer);
      message(ids.map((id, i) => dialogs[i]!.method + " " + replies.get(id)).join("\n"));
      settle();
    },
  };
}

async function play(script: string, args: string[], history: number) {
  const path = "notes.txt";
  switch (script) {
    case "Reply":
      message(
        existsSync(join(process.env.HOME!, "negative"))
          ? "not ok"
          : history === 0 || history === 1
            ? "ok"
            : "blue",
      );
      break;
    case "Run":
      tool("bash", { command: "cat notes.txt" }, "red green");
      message("red");
      break;
    case "Use":
      tool("edit", { path, edits: [{ oldText: "red", newText: "blue" }] }, "changed");
      writeFileSync(path, "blue green\n");
      message("done");
      break;
    case "fail":
      send("message_end", {
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "Provider has no credentials",
        },
      });
      break;
    case "ui":
      send("extension_ui_request", { method: "notify", message: "Notice", id: "n" });
      send("extension_ui_request", { method: "confirm", id: "q", title: "Continue?" });
      return;
    case "crash":
      update("text_delta", { delta: "partial" });
      send("tool_execution_start", {
        toolName: "bash",
        toolCallId: "bash",
        args: { command: "pwd" },
      });
      process.exitCode = 1;
      return;
    case "stubborn":
      setInterval(() => {}, 60000);
      message("ready");
      break;
    case "unfinished":
      process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }));
      process.exitCode = 1;
      return;
    case "fast-exit":
    case "idle-crash":
    case "exit":
      if (script === "idle-crash") process.exitCode = 1;
      message("before exit");
      settle();
      return;
    case "env":
      message(JSON.stringify({ args, folder: process.cwd(), names: Object.keys(process.env) }));
      break;
    case "history":
      message(String(history));
      break;
    default:
      update("thinking_start");
      for (const delta of ["first", "second", "third"]) update("thinking_delta", { delta });
      update("thinking_end", { content: "firstsecondthird" });
      send("message_end", {
        message: {
          role: "assistant",
          content: [{ type: "thinking", thinking: "firstsecondthird" }],
          stopReason: "stop",
        },
      });
      message("```ts\nlet a = 1;\n```");
      tool("bash", { command: "pwd" }, "here");
      tool("edit", { path, edits: [{ oldText: "red", newText: "blue" }] }, "changed");
      tool("write", { path, content: "text" }, "Successfully wrote");
      tool("read", { path }, "text");
      tool("grep", { pattern: "search", path }, "match");
      tool("find", { pattern: "*.ts" }, "found");
      tool("ls", {}, "listing");
      message("finished");
  }
  send("agent_end", { messages: [], willRetry: false });
  settle();
}

type StandInModel = {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
  input: string[];
  thinkingLevelMap?: Record<string, string | null>;
};

const models: StandInModel[] = [
  { provider: "example", id: "vision", name: "Vision", reasoning: true, input: ["text", "image"] },
  { provider: "other", id: "reason/v2", name: "Reason", reasoning: true, input: ["text"] },
  { provider: "example", id: "plain", name: "", reasoning: false, input: ["text"] },
  { provider: "bad provider", id: "invalid", name: "Invalid", reasoning: false, input: ["text"] },
];
const allLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const leveledModels: StandInModel[] = [
  ...models,
  {
    provider: "other",
    id: "lofty",
    name: "Lofty",
    reasoning: true,
    input: ["text"],
    thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, max: "max" },
  },
];
const withoutOffModels: StandInModel[] = models.map((model) =>
  model.id === "vision"
    ? {
        ...model,
        thinkingLevelMap: { off: null, minimal: null, medium: null, max: "max" },
      }
    : model,
);
const savedLevels: Readonly<Record<string, string>> = { vision: "high", "reason/v2": "low" };

function supportedLevels(model: StandInModel) {
  if (!model.reasoning) return ["off"];
  return allLevels.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    return level === "xhigh" || level === "max" ? mapped !== undefined : true;
  });
}

function clampLevel(model: StandInModel, level: string) {
  const available = supportedLevels(model);
  if (available.includes(level)) return level;
  const requested = allLevels.indexOf(level);
  if (requested === -1) return available[0] ?? "off";
  for (let i = requested; i < allLevels.length; i++)
    if (available.includes(allLevels[i]!)) return allLevels[i]!;
  for (let i = requested - 1; i >= 0; i--)
    if (available.includes(allLevels[i]!)) return allLevels[i]!;
  return available[0] ?? "off";
}

function levelAfterSwitch(id: string, current: string) {
  return savedLevels[id] ?? (id === "lofty" && current !== "max" ? "high" : current);
}
const commands = [
  { name: "example", source: "extension" },
  { name: "quick", source: "prompt", description: "Quick reply" },
  { name: "skill:demo", source: "skill", description: "" },
];

function compact(reason: string) {
  const result = { tokensBefore: 3200, estimatedTokensAfter: 420, summary: "omitted summary" };
  send("compaction_start", { reason });
  send("compaction_end", { reason, result, aborted: false, willRetry: reason === "overflow" });
  return result;
}

function describeInput(record: RecordData) {
  const images = (record.images ?? []) as { mimeType: string; data: string }[];
  return [
    ...images.map((image) => image.mimeType + " " + Buffer.from(image.data, "base64").length),
    ...String(record.message)
      .split("\n")
      .filter((line) => line.startsWith("Attached file: ")),
  ].join("\n");
}

export async function runStandIn([version, auth, scenario, ...args]: string[]) {
  const path = args.includes("--extension") ? args[args.indexOf("--extension") + 1] : undefined;
  let pipe = false;
  try {
    pipe = fstatSync(3).isSocket();
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code !== "EBADF") throw caught;
    pipe = false;
  }
  if (pipe !== !!path || (pipe && (args.includes("--no-session") || !args.includes("--mode"))))
    process.exit(98);
  if (path && scenario === "early-close") closeSync(3);
  if (path && scenario === "exit-pipe") return;
  let access =
    path && !["stall", "early-close", "late-read", "after-deadline"].includes(scenario!)
      ? await loadExtension(path, scenario!)
      : undefined;
  let tools: FakeTools | undefined;
  if (access && process.env.WHALESHARK_FAKE_SINK) {
    const { tell } = await import("../apps/server/src/fake-tool-scripts.ts");
    await tell({ type: "tools", pid: process.pid, ...access });
  }
  if (access && scenario === "failed-start") {
    console.error(access.token);
    process.exitCode = 1;
    return;
  }
  if (args[0] === "--version") {
    if (version === "hang") setInterval(() => {}, 60000);
    else console.log(version);
    return;
  }
  if (args[0] === "auth") {
    if (
      args.length !== 4 ||
      args[1] !== "check" ||
      args[2] !== "--provider" ||
      args[3] !== "example" ||
      process.cwd() !== process.env.HOME
    )
      process.exitCode = 99;
    else if (auth === "-1") setInterval(() => {}, 60000);
    else process.exitCode = Number(auth);
    console.log("synthetic-private-auth-output");
    return;
  }
  const store = process.env.PI_CODING_AGENT_SESSION_DIR ?? join(process.env.HOME!, "pi-sessions");
  const title = args.includes("--no-tools");
  const listing = args.includes("--no-session") && !title;
  let titleText: string | null = null;
  if (!listing && !title) mkdirSync(store, { recursive: true });
  else if (listing) {
    const trace = join(process.env.HOME!, "pi-listings");
    appendFileSync(
      trace,
      JSON.stringify({
        folder: process.cwd(),
        mode: statSync(".").mode & 0o777,
        args,
        pid: process.pid,
      }) + "\n",
    );
    if (version === "hang-listing") {
      process.stdin.resume();
      await once(process.stdin, "end");
      return;
    }
  }
  const argument = (name: string) =>
    args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const offered =
    scenario === "levels"
      ? leveledModels
      : scenario.startsWith("no-off")
        ? withoutOffModels
        : scenario.startsWith("late") && !existsSync(join(process.env.HOME!, "pi-newest-models"))
          ? models.slice(0, 1)
          : models;
  let model = offered.find((m) => m.provider + "/" + m.id === argument("--model")) ?? offered[0]!;
  let thinkingLevel = clampLevel(
    model,
    argument("--thinking") ?? (model.reasoning ? "medium" : "off"),
  );
  if (scenario === "levels") thinkingLevel = levelAfterSwitch(model.id, thinkingLevel);
  let stats = 0;
  let prompt: RecordData = {};
  let steering: RecordData | undefined;
  let step = 0;
  function nextTool() {
    tool("command-" + ++step, {}, "ok");
  }
  function advance() {
    if (script !== "steer" && script !== "Perform") return;
    if (steering) {
      const submitted = steering;
      steering = undefined;
      send("queue_update", { steering: [], followUp: [] });
      send("message_start", {
        message: { role: "user", content: [{ type: "text", text: submitted.message }] },
      });
      if (submitted.images) message(describeInput(submitted));
    }
    if (step < 4) nextTool();
    if (step === 4) {
      message("blue");
      settle();
    }
  }
  process.on("SIGUSR2", advance);
  const index = args.indexOf("--session");
  const sessionId = index < 0 ? randomUUID() : args[index + 1]!;
  const file = join(store, sessionId);
  if (index >= 0 && !existsSync(file)) {
    console.error(`No session found matching '${sessionId}'`);
    process.exitCode = 1;
    return;
  }
  let history = 0;
  let usage = 0;
  let usageStep: string | undefined;
  function save() {
    writeFileSync(file, JSON.stringify({ history, model, thinkingLevel, usage }));
  }
  function countUsage() {
    usage++;
    save();
  }
  if (index >= 0) {
    const saved = JSON.parse(readFileSync(file, "utf8")) as {
      history: number;
      usage: number;
      model: typeof model;
      thinkingLevel: string;
    };
    history = saved.history;
    usage = saved.usage;
    model = saved.model;
    thinkingLevel = saved.thinkingLevel;
  }
  let script = "";
  let dialogs: ReturnType<typeof ask> | undefined;
  let cleared = false;
  let tick: NodeJS.Timeout | undefined;
  let pending = false;
  let referenced = false;
  let toolRun: Promise<void> | undefined;
  async function run() {
    pending = false;
    send("agent_start");
    send("message_start", { message: { role: "user", content: prompt.message } });
    dialogs = undefined;
    switch (script) {
      case "ask":
      case "ask-many":
      case "ask-flood":
      case "ask-timeout":
        dialogs = ask(script, prompt.message === "ask-timeout hold");
        return;
      case "mcp-dialog":
        send("extension_ui_request", {
          method: "select",
          id: "choice",
          title: "Pick " + access!.token,
          options: ["Option " + access!.token],
        });
        return;
      case "mcp-echo": {
        const token = access!.token;
        const escaped = token.replace(/./gu, (c) => "\\u00" + c.charCodeAt(0).toString(16));
        process.stderr.write(token.slice(0, 21));
        process.stderr.write(token.slice(21) + "\n");
        process.stderr.write(token.slice(0, 21) + "\n" + token.slice(21) + "\n");
        process.stdout.write("malformed " + token + "\n");
        process.stdout.write(
          JSON.stringify({ type: token, toolName: token }).replaceAll(token, escaped) + "\n",
        );
        tool("sample", { [token]: token }, token);
        for (const [contentIndex, type] of ["text_delta", "thinking_delta"].entries()) {
          update(type, { contentIndex, delta: "part " + token.slice(0, 21) });
          update(type, { contentIndex, delta: token.slice(21) + "." });
        }
        return void settle();
      }
      case "mcp-info":
        message(JSON.stringify({ path, pipe, digest: access && digest(access.token) }));
        return void settle();
      case "mcp-message":
      case "mcp-find-secret":
      case "mcp-length":
      case "mcp-hold": {
        if (scenario === "after-deadline" && path && !access)
          access = await loadExtension(path, scenario);
        if (!access) throw new Error("Missing grant");
        const { FakeTools } = await import("../apps/server/src/fake-tool-scripts.ts");
        tools ??= new FakeTools(access);
        toolRun = playTools(tools, script, tool).then((answer) => {
          if (answer !== undefined) {
            message(answer);
            settle();
          } else if (scenario === "after-deadline") {
            tools = undefined;
            settle();
          }
        });
        return;
      }
      case "models":
        message(model.provider + "/" + model.id + " " + thinkingLevel + " " + JSON.stringify(args));
        return void settle();
      case "steer":
      case "Perform":
      case "Wait":
        step = 0;
        return nextTool();
      case "auto-compact":
        compact("overflow");
        message("retried");
        return void settle();
      case "usage":
      case "usage-resume":
      case "Return":
        usageStep =
          script === "Return" && existsSync(join(process.env.HOME!, "negative"))
            ? "usage unpriced"
            : String(prompt.message);
        countUsage();
        send("turn_end");
        return;
      case "context":
        stats = 0;
        for (let i = 0; i < 3; i++) send("turn_end");
        return void settle();
      case "commands":
      case "/example":
      case "/quick":
        message(String(prompt.message));
        return void settle();
      case "look":
      case "":
        message(describeInput(prompt));
        return void settle();
      case "Identify": {
        const file = String(prompt.message).split("Attached file: ")[1];
        if (file && prompt.images) message("red " + readFileSync(file, "utf8").split(" ")[0]);
        return void settle();
      }
      case "Answer":
        message("ok");
        send("turn_end");
        return void settle();
    }
    if (["slow", "deaf", "queued-abort", "Write"].includes(script)) {
      cleared = false;
      update("text_delta", { delta: "working" });
      let count = 0;
      tick = setInterval(() => {
        update("text_delta", { delta: "." });
        if (++count >= 600) {
          clearInterval(tick);
          settle();
        }
      }, 100);
    } else await play(script, args, history - 1);
  }
  async function handle(record: RecordData) {
    const { id, type } = record;
    const respond = (data?: RecordData) => {
      const response = { type: "response", id, command: type, success: true, data };
      let event: RecordData | undefined;
      if (title && type === "get_state" && scenario === "level-change" && thinkingLevel === "off") {
        thinkingLevel = "high";
        event = { type: "thinking_level_changed", level: thinkingLevel };
      }
      if (type === "get_last_assistant_text") {
        if (scenario === "late-dialog" || scenario === "late-bad-dialog")
          event = {
            type: "extension_ui_request",
            method: "confirm",
            id: scenario === "late-dialog" ? "q" : null,
          };
        if (scenario === "late-retry") event = { type: "auto_retry_start" };
        if (scenario === "late-level" || scenario === "no-off-level-change")
          event = { type: "thinking_level_changed", level: "high" };
        if (scenario === "late-same-level" || scenario === "no-off-same-level")
          event = { type: "thinking_level_changed", level: thinkingLevel };
      }
      process.stdout.write(
        JSON.stringify(response) + "\n" + (event ? JSON.stringify(event) + "\n" : ""),
      );
    };
    switch (type) {
      case "get_state":
        if (listing && scenario === "dialog")
          send("extension_ui_request", { method: "input", id: "listing", title: "Name" });
        respond({
          sessionId,
          sessionFile: listing || title ? undefined : file,
          model: title && scenario === "no-default" ? null : model,
          thinkingLevel: title && scenario === "unconfirmed" ? "medium" : thinkingLevel,
          isStreaming: false,
        });
        if (scenario === "late-read" && path && !access)
          access = await loadExtension(path, scenario);
        if (scenario === "other-extension")
          send("extension_error", {
            extensionPath: "/tmp/other.ts",
            error: "Failed to read /tmp/whaleshark/sample",
          });
        if (scenario === "disabled" && path)
          send("extension_error", {
            extensionPath: path,
            event: "session_start",
            error: "Disabled",
          });
        if (pending) {
          referenced = true;
          await run();
        }
        break;
      case "get_available_models":
        if (auth === "1" || auth === "2") {
          respond({ models: [] });
          break;
        }
        respond({
          models:
            title && scenario !== "unpriced"
              ? offered.map((model, index) => ({
                  ...model,
                  cost: { input: 1, output: [5, 0, 2, 0][index] ?? 1 },
                }))
              : offered,
        });
        break;
      case "get_available_thinking_levels":
        respond({ levels: supportedLevels(model) });
        break;
      case "get_commands":
        respond({ commands: args.includes("--approve") ? commands : commands.slice(1) });
        break;
      case "set_model": {
        const target = offered.find(
          (m) => m.provider === record.provider && m.id === record.modelId,
        );
        if (!target || script === "refuse-model")
          send("response", { id, command: type, success: false, error: "Model refused" });
        else {
          model = target;
          if (scenario === "levels") thinkingLevel = levelAfterSwitch(model.id, thinkingLevel);
          thinkingLevel = clampLevel(model, thinkingLevel);
          respond(model);
        }
        break;
      }
      case "set_thinking_level": {
        const previous = thinkingLevel;
        thinkingLevel = clampLevel(model, String(record.level));
        if (thinkingLevel !== previous) send("thinking_level_changed", { level: thinkingLevel });
        respond();
        break;
      }
      case "steer":
        if (prompt.message === "ask-timeout hold" && record.message === "finish") {
          respond({ disposition: "handled" });
          settle();
          break;
        }
        if (script === "mcp-find-secret" && record.message === "ask-flood") {
          respond({ disposition: "handled" });
          dialogs = ask("ask-flood");
          break;
        }
        if (steering) throw new Error("Only one steer may wait");
        steering = record;
        appendFileSync(join(process.env.HOME!, "steers"), "s");
        send("queue_update", { steering: [record.message], followUp: [] });
        respond({ disposition: "queued" });
        if (script === "Perform") {
          advance();
          advance();
          advance();
        }
        break;
      case "compact":
        if (usage) {
          usageStep = "compact";
          countUsage();
        }
        respond(compact("manual"));
        break;
      case "get_session_stats":
        if (!usageStep) {
          respond({
            tokens: {
              input: 10 * usage,
              output: 4 * usage,
              cacheRead: 2 * usage,
              cacheWrite: usage,
            },
            cost: (3 * usage) / 1_000_000,
            contextUsage: { tokens: ++stats * 100, contextWindow: 2000 },
          });
          break;
        }
        if (usageStep === "usage invalid") {
          respond({
            tokens: { input: "synthetic-pi-private-stats" },
            contextUsage: { tokens: 55, contextWindow: 2000 },
          });
          usageStep = undefined;
          settle();
          break;
        }
        respond({
          tokens: {
            input: 10 * usage,
            output: 4 * usage,
            cacheRead: 2 * usage,
            cacheWrite: usage,
            total: 17 * usage,
          },
          cost: usageStep === "usage unpriced" ? undefined : (3 * usage) / 1_000_000,
        });
        if (usageStep === "usage") {
          usageStep = "finish";
          tool("read", { path: "notes.txt" }, "text");
          countUsage();
          send("turn_end");
          break;
        }
        if (usageStep === "usage hold") message("waiting");
        else if (usageStep === "usage fail") {
          send("message_end", {
            message: {
              role: "assistant",
              stopReason: "error",
              content: [],
              errorMessage: "Quota exceeded. Try again in one hour.",
            },
          });
          settle();
        } else if (usageStep !== "compact") {
          message("ok");
          settle();
        }
        usageStep = undefined;
        break;
      case "prompt":
        if (title) {
          const text = JSON.parse(String(record.message).split("\n").at(-1)!) as string;
          const answer = testTitle(scenario!, text, {
            args,
            model: model.provider + "/" + model.id,
            thinkingLevel,
            points: Array.from(text).length,
          });
          if (scenario !== "early")
            respond({ disposition: scenario === "refused" ? "handled" : "started" });
          titleText = await answer;
          if (scenario === "dialog" || scenario === "bad-dialog") {
            send("extension_ui_request", {
              method: "confirm",
              title: "Continue?",
              id: scenario === "dialog" ? "q" : null,
            });
            break;
          }
          if (scenario === "retry") send("auto_retry_start");
          if (scenario === "error" || scenario === "length")
            send("message_end", { message: { role: "assistant", stopReason: scenario } });
          if (scenario === "unicode") titleText = "🐋".repeat(10001);
          settle(scenario === "aborted");
          if (scenario === "early") respond({ disposition: "started" });
          break;
        }
        if (listing) throw new Error("Unexpected prompt during listing");
        prompt = record;
        script = String(record.message).split(/\s/)[0]!;
        if (script === "Show") script = "mcp-message";
        if (script === "Find") script = "mcp-length";
        history++;
        save();
        if (script === "refused")
          send("response", { id, command: type, success: false, error: "Prompt refused" });
        else if (script === "handled" || script === "queued") {
          respond({ disposition: script });
          referenced = true;
        } else {
          respond({ disposition: "started" });
          if (referenced || script === "fast-exit") await run();
          else pending = true;
        }
        break;
      case "get_last_assistant_text":
        respond({
          text:
            scenario === "no-text"
              ? null
              : scenario === "bad-text"
                ? 42
                : scenario === "missing-text"
                  ? undefined
                  : titleText,
        });
        break;
      case "extension_ui_response":
        if (listing && id === "listing" && record.cancelled)
          writeFileSync(join(process.env.HOME!, "listing-cancelled"), "yes");
        dialogs?.reply(record);
        if (title && id === "q" && record.cancelled)
          writeFileSync(join(process.env.HOME!, "title-cancelled"), "yes");
        if (id === "q" && script === "ui") {
          message(record.cancelled ? "cancelled" : "accepted");
          settle();
        }
        break;
      case "clear_queue":
        cleared = true;
        if (steering) appendFileSync(join(process.env.HOME!, "steers"), "c");
        respond({
          steering: steering ? [steering.message] : [],
          followUp: script === "queued-abort" ? ["queued"] : [],
        });
        steering = undefined;
        break;
      case "abort":
        dialogs?.stop();
        if (script === "deaf") return;
        clearInterval(tick);
        if (script === "queued-abort")
          update("text_delta", { delta: cleared ? " clear_queue first" : " abort first" });
        settle(true);
        respond();
    }
  }
  let rest = "";
  process.stdin.setEncoding("utf8");
  try {
    for await (const chunk of process.stdin) {
      const lines = (rest + String(chunk)).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (access && line.includes(access.token)) process.exit(98);
        await handle(JSON.parse(line) as RecordData);
      }
      if (!pending && ["exit", "crash", "idle-crash", "fast-exit", "unfinished"].includes(script))
        return;
    }
  } finally {
    dialogs?.stop();
    if (script === "mcp-echo") process.stderr.write(access!.token);
    await toolRun;
    if (tools) await (await tools.client()).close();
    clearInterval(tick);
  }
}
