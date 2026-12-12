import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { acpAdapter } from "./acp.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { antigravity } from "./antigravity.ts";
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
    pauseOutput: () => {},
    resumeOutput: () => {},
    close: () => Promise.resolve(),
  };
}

const line = (message: object) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;

const chunk = (text: string) =>
  line({
    method: "session/update",
    params: {
      sessionId: "a1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

const requests = Array.from({ length: 20 }, (_, sent) =>
  line({ id: `r${sent}`, method: "fs/read_text_file", params: {} }),
);

function lateWritingProcess(options: AgentProcessOptions, between: (id: number) => string) {
  let turns = 0;
  let wroteLate = false;
  const answers: Record<string, () => unknown> = {
    initialize: () => ({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } },
    }),
    "session/new": () => ({ sessionId: "a1" }),
  };
  return {
    pid: 1,
    started: Promise.resolve(),
    write(text: string) {
      const { id, method = "" } = JSON.parse(text) as { id?: number; method?: string };
      if (typeof id !== "number" || method === "") return;
      setImmediate(() => {
        const answer = answers[method];
        if (answer) options.onOutput(line({ id, result: answer() }));
        else if (method !== "session/prompt") {
          wroteLate = true;
          options.onOutput(between(id));
        } else {
          if (turns === 1 && !wroteLate) options.onOutput(chunk("late"));
          options.onOutput(
            `${chunk(`reply ${++turns}`)}${line({ id, result: { stopReason: "end_turn" } })}`,
          );
        }
      });
    },
    pauseOutput: () => {},
    resumeOutput: () => {},
    close: () => Promise.resolve(),
  };
}

function answeringProcess(options: AgentProcessOptions) {
  const answers: Record<string, unknown> = {
    initialize: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } },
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
        for (const request of requests) options.onOutput(request);
        options.onOutput(line({ id: message.id, result: { stopReason: "end_turn" } }));
        options.onExit({ code: 0, signal: null });
      });
    },
    pauseOutput: () => {},
    resumeOutput: () => {},
    close: () => Promise.resolve(),
  };
}

async function openWith(
  hooks: AcpHooks,
  spawn: typeof fake.spawn,
  clock: TestClock = new TestClock(),
) {
  fake.spawn = spawn;
  const folder = mkdtempSync(join(tmpdir(), "ws-acp-order-"));
  folders.push(folder);
  const events: AdapterEvent[] = [];
  const adapter = acpAdapter(hooks, {
    locate: () => acpStandIn(),
    clock,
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

const hookSets = [antigravity, acpTest] as const;

describe.each(hookSets)("$name, when it answers the prompt and ends at once", (hooks) => {
  test("the turn ends as done before the exit is reported, however much is queued before the answer", async () => {
    const { session, events } = await openWith(hooks, answeringProcess);
    await session.startTurn("hello", []);
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"));
    expect(events.slice(-2)).toEqual([
      { type: "turn-ended", outcome: "done" },
      { type: "exited", code: 0, signal: null },
    ]);
    await session.close();
  });
});

function pausableProcess(options: AgentProcessOptions, bursts: number[]) {
  const waiting: (() => void)[] = [];
  let paused = false;
  const flow = () => {
    let burst = 0;
    while (!paused && waiting.length > 0) {
      burst++;
      waiting.shift()?.();
    }
    if (burst > 0) bursts.push(burst);
  };
  const later = (run: () => void) => {
    waiting.push(run);
    setImmediate(flow);
  };
  return {
    ...answeringProcess({
      ...options,
      onOutput: (text) => later(() => options.onOutput(text)),
      onExit: (exit) => later(() => options.onExit(exit)),
    }),
    pauseOutput: () => (paused = true),
    resumeOutput: () => {
      paused = false;
      setImmediate(flow);
    },
  };
}

describe.each(hookSets)("$name, when it writes requests faster than they are handled", (hooks) => {
  test("its output is paused at each request until that one is handled", async () => {
    const bursts: number[] = [];
    const { session, events } = await openWith(hooks, (options) =>
      pausableProcess(options, bursts),
    );
    await session.startTurn("hello", []);
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"));
    expect(bursts.length).toBeGreaterThan(20);
    expect(new Set(bursts)).toEqual(new Set([1]));
    await session.close();
  });
});

describe.each(hookSets)("$name, when it writes more of a turn after the turn's end", (hooks) => {
  const refused = (id: number) => line({ id, error: { code: -32601, message: "Unknown method" } });

  test.each<[string, (id: number, clock: TestClock) => string]>([
    ["before it answers what it is asked next", (id) => `${chunk("late")}${refused(id)}`],
    ["right behind that answer", (id) => `${refused(id)}${chunk("late")}`],
    [
      "behind requests that are still read when that answer is given up",
      (_id, clock) => {
        queueMicrotask(() => clock.advance(1_000));
        return `${requests.join("")}${chunk("late")}`;
      },
    ],
  ])("what it writes %s is not in the next turn", async (_when, between) => {
    const clock = new TestClock();
    const { session, events } = await openWith(
      hooks,
      (options) => lateWritingProcess(options, (id) => between(id, clock)),
      clock,
    );
    const ends = () => events.filter((event) => event.type === "turn-ended");
    await session.startTurn("one", []);
    await vi.waitFor(() => expect(ends()).toHaveLength(1));
    await session.startTurn("two", []);
    await vi.waitFor(() => expect(ends()).toHaveLength(2));
    const texts = events.flatMap((event) =>
      event.type === "item-added" ? [event.content.text] : [],
    );
    expect(texts).toEqual(["reply 1", "reply 2"]);
    expect(JSON.stringify(events)).not.toContain("late");
    await session.close();
  });
});

describe.each(hookSets)("$name, when it ends while the open is failing", (hooks) => {
  test("the turn fails with the agent's text before the exit is reported", async () => {
    const { session, events } = await openWith(hooks, failingProcess);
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
