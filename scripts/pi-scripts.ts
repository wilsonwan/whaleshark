import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

async function play(script: string, args: string[], history: number) {
  const path = "notes.txt";
  switch (script) {
    case "Reply":
      message(history === 0 ? "ok" : "blue");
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
    case "blocks":
      message("one", "two");
      tool("read", { path }, "read");
      message("three");
      break;
    case "errors":
      tool("bash", { command: "false" }, "failed", true);
      tool("extension", { x: 1 }, "error", true);
      message("finished");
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
    case "retry-fail":
      for (const attempt of [1, 2]) send("auto_retry_start", { attempt, delayMs: attempt * 1000 });
      send("auto_retry_end", { success: false, finalError: "Retries exhausted" });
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
    case "missing-end":
      send("message_start", { message: { role: "assistant" } });
      update("text_delta", { delta: "first" });
      send("message_end", {
        message: {
          role: "assistant",
          stopReason: "stop",
          content: [{ type: "text", text: "hidden" }, null],
        },
      });
      message("second");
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
    case "late":
      settle();
      update("text_delta", { delta: "late one" });
      update("text_delta", { delta: "late two" });
      return;
    case "malformed":
      process.stdout.write("broken\n");
      send("mystery");
      update("text_delta", { delta: 5 });
      send("response", { command: "abort", id: "other", success: true });
      send("response", { command: "parse", success: false });
      message("a\u2028b\u2029c");
      process.stdout.write("x".repeat(17 * 1024 * 1024) + "\n");
      message("recovered");
      break;
    case "flood":
      for (let i = 0; i < 1024; i++) {
        if (!update("text_delta", { delta: "a".repeat(65536) }))
          await once(process.stdout, "drain");
      }
      tool("bash", { command: "print" }, "x".repeat(2 * 1024 * 1024) + "end");
      tool(
        "edit",
        {
          path,
          edits: [{ oldText: "a".repeat(2 * 1024 * 1024), newText: "b".repeat(2 * 1024 * 1024) }],
        },
        "changed",
      );
      break;
    case "env":
      message(JSON.stringify({ args, folder: process.cwd(), names: Object.keys(process.env) }));
      break;
    case "history":
      message(String(history));
      break;
    case "extension-error":
      send("extension_error", { event: "tool_call", extensionPath: "test.ts", error: "private" });
      message("after extension");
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

export async function runStandIn([version, auth, ...args]: string[]) {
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
  const store = join(process.env.HOME!, "pi-sessions");
  mkdirSync(store, { recursive: true });
  const index = args.indexOf("--session");
  const sessionId = index < 0 ? randomUUID() : args[index + 1]!;
  const file = join(store, sessionId);
  if (index >= 0 && !existsSync(file)) {
    console.error(`No session found matching '${sessionId}'`);
    process.exitCode = 1;
    return;
  }
  let history = index < 0 ? 0 : Number(readFileSync(file, "utf8"));
  let script = "";
  let cleared = false;
  let tick: NodeJS.Timeout | undefined;
  let pending = false;
  let referenced = false;
  async function run() {
    pending = false;
    send("agent_start");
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
    const respond = (data?: RecordData) =>
      send("response", { id, command: type, success: true, data });
    switch (type) {
      case "get_state":
        respond({ sessionId });
        if (pending) {
          referenced = true;
          await run();
        }
        break;
      case "prompt":
        script = String(record.message).split(" ")[0]!;
        writeFileSync(file, String(++history));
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
      case "extension_ui_response":
        if (id === "q" && script === "ui") {
          message(record.cancelled ? "cancelled" : "accepted");
          settle();
        }
        break;
      case "clear_queue":
        cleared = true;
        respond({ steering: [], followUp: script === "queued-abort" ? ["queued"] : [] });
        break;
      case "abort":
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
      for (const line of lines) await handle(JSON.parse(line) as RecordData);
      if (!pending && ["exit", "crash", "idle-crash", "fast-exit", "unfinished"].includes(script))
        return;
    }
  } finally {
    clearInterval(tick);
  }
}
