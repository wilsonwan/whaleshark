import { fileURLToPath } from "node:url";
import type { AdapterEvent, AgentAdapter } from "./adapter.ts";
import { LineSplitter, startAgentProcess } from "./agent-process.ts";
import { fakeAuthor } from "./fake-scripts.ts";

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
]);

/**
 * The adapter of the scripted fake agent: deterministic, spending no model usage, run as a child
 * process like a real agent. Tests choose it through the test entry. It is never offered to users,
 * and the production entry never imports it.
 */
export const fakeAdapter: AgentAdapter = {
  id: "fake",
  name: fakeAuthor,
  check: async () => ({ state: "ready", version: null }),
  async open({ sessionId, folder, reference, report, drop, rawLog, log, env, processes }) {
    const lines = new LineSplitter(
      maxLine,
      (line) => {
        // Every event the program plays goes to the raw log, for debugging.
        rawLog(line);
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
        report({ type: "exited", ...exit });
      },
    });
    return {
      startTurn: (text) => agent.write(`${JSON.stringify({ type: "turn", text })}\n`),
      interrupt: () => agent.write(`${JSON.stringify({ type: "interrupt" })}\n`),
      answer: (key, answer) => agent.write(`${JSON.stringify({ type: "answer", key, answer })}\n`),
      close: () => agent.close(),
    };
  },
};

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
