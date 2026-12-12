import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { acpAdapter } from "./acp.ts";
import { acpTest } from "./test-acp-hooks.ts";
import { TestClock } from "./test-sessions.ts";
import { acpStandIn, acpVersions } from "./test-setups.ts";
import type { AgentProcessOptions } from "./agent-process.ts";

const fake = vi.hoisted(() => ({
  spawn: (_options: AgentProcessOptions): unknown => undefined,
}));

vi.mock("./agent-process.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agent-process.ts")>()),
  spawnAgentProcess: (options: AgentProcessOptions) => fake.spawn(options),
}));

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function failingProcess(options: AgentProcessOptions) {
  return {
    pid: 1,
    started: Promise.resolve(),
    write(text: string) {
      const message = JSON.parse(text) as { id: number; method: string };
      if (message.method !== "initialize") return;
      setImmediate(() => {
        options.onOutput(
          `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "The agent cannot start" } })}\n`,
        );
        options.onExit({ code: 1, signal: null });
      });
    },
    close: () => Promise.resolve(),
  };
}

const line = (message: object) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;

function answeringProcess(options: AgentProcessOptions) {
  const answers: Record<string, unknown> = {
    initialize: { protocolVersion: 1, agentCapabilities: {} },
    "session/new": { sessionId: "a1" },
  };
  return {
    pid: 1,
    started: Promise.resolve(),
    write(text: string) {
      const message = JSON.parse(text) as { id?: number; method?: string };
      if (message.method === undefined || message.id === undefined) return;
      setImmediate(() => {
        if (message.method !== "session/prompt") {
          options.onOutput(line({ id: message.id, result: answers[message.method as string] }));
          return;
        }
        for (let sent = 0; sent < 20; sent++) {
          options.onOutput(line({ id: `r${sent}`, method: "fs/read_text_file", params: {} }));
        }
        options.onOutput(line({ id: message.id, result: { stopReason: "end_turn" } }));
        options.onExit({ code: 0, signal: null });
      });
    },
    close: () => Promise.resolve(),
  };
}

async function openWith(spawn: typeof fake.spawn) {
  fake.spawn = spawn;
  const folder = mkdtempSync(join(tmpdir(), "ws-acp-order-"));
  folders.push(folder);
  const events: AdapterEvent[] = [];
  const adapter = acpAdapter(acpTest, {
    locate: () => acpStandIn(),
    clock: new TestClock(),
    versions: acpVersions,
  });
  const session = await adapter.open({
    sessionId: "order",
    folder,
    mode: "full-access",
    model: null,
    thinkingLevel: null,
    trusted: true,
    reference: undefined,
    report: (event) => events.push(event),
    drop: () => {},
    rawLog: () => {},
    log: () => {},
    env: { PATH: process.env.PATH ?? "", HOME: folder },
    processes: { add: () => {}, remove: () => {} },
  });
  return { session, events };
}

describe("an agent that answers the prompt and ends at once", () => {
  test("the turn ends as done before the exit is reported, however much is queued before the answer", async () => {
    const { session, events } = await openWith(answeringProcess);
    await session.startTurn("hello", []);
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"));
    expect(events.slice(-2)).toEqual([
      { type: "turn-ended", outcome: "done" },
      { type: "exited", code: 0, signal: null },
    ]);
    await session.close();
  });
});

describe("an agent that ends while the open is failing", () => {
  test("the turn fails with the agent's text before the exit is reported", async () => {
    const { session, events } = await openWith(failingProcess);
    const outcome = await Promise.resolve(session.startTurn("hello", [])).then(
      () => undefined,
      (error: unknown) => ({
        text: (error as Error).message,
        exitsBefore: events.filter((event) => event.type === "exited").length,
      }),
    );
    expect(outcome).toEqual({ text: "The agent cannot start", exitsBefore: 0 });
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === "exited")).toEqual([
        { type: "exited", code: 1, signal: null },
      ]),
    );
    await session.close();
  });
});
