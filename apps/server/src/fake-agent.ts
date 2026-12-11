import { fileURLToPath } from "node:url";
import type { PermissionMode } from "@whaleshark/protocol";
import type { AdapterEvent, AgentAdapter, ModeSwitch } from "./adapter.ts";
import { LineSplitter, startAgentProcess } from "./agent-process.ts";
import { fakeAuthor, fakeModes } from "./fake-scripts.ts";

/** The fake agent's program, which its adapter starts as a child process. */
export const fakeProgramPath = fileURLToPath(new URL("./fake-agent-program.ts", import.meta.url));

/** The longest line the adapter reads from the program. A longer one is left out. */
const maxLine = 8 * 1024 * 1024;

const eventTypes = new Set([
  "item-added",
  "item-changed",
  "text-appended",
  "turn-ended",
  "reference",
  "conversation-gone",
  "request",
  "request-withdrawn",
  "message-taken",
]);

/**
 * The adapter of the scripted fake agent: deterministic, spending no model usage, run as a child
 * process like a real agent. Tests choose it through the test entry. It is never offered to users,
 * and the production entry never imports it.
 */
export const fakeAdapter: AgentAdapter = {
  id: "fake",
  name: fakeAuthor,
  permissionModes: fakeModes.map((mode) => ({ mode, enforcedBy: "agent" })),
  capabilities: { steer: true },
  tools: "http",
  check: async () => ({ state: "ready", version: null }),
  async open({
    sessionId,
    folder,
    mode,
    trusted,
    reference,
    tools,
    report,
    drop,
    rawLog,
    log,
    env,
    processes,
  }) {
    let switching: ((result: ModeSwitch) => void) | undefined;
    const lines = new LineSplitter(
      maxLine,
      (line) => {
        // Every event the program plays goes to the raw log, for debugging.
        rawLog(line);
        const reply = parseModeReply(line);
        if (reply !== undefined) {
          const settle = switching;
          switching = undefined;
          settle?.(
            reply.switched
              ? { outcome: "switched" }
              : { outcome: "refused", text: `The fake agent has no mode ${reply.mode}` },
          );
          return;
        }
        const event = parseEvent(line);
        if (event) report(event);
        else drop("a line from the fake agent that is not an event");
      },
      () => {
        rawLog("(a line over 8 MiB was left out)");
        drop("a line from the fake agent over 8 MiB");
      },
    );
    const agent = await startAgentProcess({
      command: process.execPath,
      args: [
        "--disable-sigusr1",
        fakeProgramPath,
        sessionId,
        mode,
        trusted ? "trusted" : "untrusted",
        ...(reference === undefined ? [] : [reference]),
      ],
      env,
      folder,
      sessionId,
      log,
      rawLog,
      processes,
      onOutput: (text) => lines.push(text),
      onExit: (exit) => {
        lines.end();
        switching?.({ outcome: "failed", text: "The fake agent ended before it switched" });
        switching = undefined;
        report({ type: "exited", ...exit });
      },
    });
    if (tools !== undefined) {
      agent.write(`${JSON.stringify({ type: "tools", url: tools.url, token: tools.token })}\n`);
    }
    return {
      startTurn: (text) => agent.write(`${JSON.stringify({ type: "turn", text })}\n`),
      interrupt: () => agent.write(`${JSON.stringify({ type: "interrupt" })}\n`),
      steer: (key, text) => agent.write(`${JSON.stringify({ type: "steer", key, text })}\n`),
      answer: (key, answer) => agent.write(`${JSON.stringify({ type: "answer", key, answer })}\n`),
      setMode: (next: PermissionMode) =>
        new Promise<ModeSwitch>((resolve) => {
          switching = resolve;
          agent.write(`${JSON.stringify({ type: "mode", mode: next })}\n`);
        }),
      close: () => agent.close(),
    };
  },
};

function parseModeReply(line: string): { mode: string; switched: boolean } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { type, mode, switched } = value as { type?: unknown; mode?: unknown; switched?: unknown };
  return type === "mode-reply" && typeof mode === "string" && typeof switched === "boolean"
    ? { mode, switched }
    : undefined;
}

/** An event the program wrote, or undefined for a line that is not one. */
function parseEvent(line: string): AdapterEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" && eventTypes.has(type) ? (value as AdapterEvent) : undefined;
}
