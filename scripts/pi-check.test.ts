import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { withTimeout } from "../apps/server/src/test-support.ts";
import { entryText } from "../apps/server/src/raw-log.ts";
import { fixture } from "../apps/server/src/pi-fixture.ts";
import { piStandIn } from "../apps/server/src/test-setups.ts";
import { PassThrough } from "node:stream";
import { PiConversation } from "../apps/server/src/pi-conversation.ts";
import { TestClock } from "../apps/server/src/test-sessions.ts";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  home,
  dataDir,
  connect,
  startSession,
  waitForOpenRequests,
  root,
  start,
  stop,
  socketPath,
  useSessionServers,
} from "../apps/server/src/test-session-server.ts";
import { CheckView, connectToServer } from "./claude-code-check.ts";
import {
  comparePiFiles,
  exercisePi,
  exercisePiConversation,
  exercisePiUsage,
  piHashes,
  piHistory,
  resumed,
  steerResult,
} from "./pi-check.ts";
import type { TimelineItem } from "../packages/protocol/src/index.ts";

useSessionServers();

test("the six manual checks work through the test entry, including a server restart", async () => {
  const lines: string[] = [];
  let close: (() => Promise<void>) | undefined;
  const open = async () => {
    await close?.();
    const server = await start("pi");
    const view = new CheckView();
    const connection = await connectToServer(socketPath, view, "pi-stand-in-check");
    close = async () => {
      connection.close();
      await stop(server);
    };
    const { client } = connection;
    view.applyEntities((await client.call("directory.subscribe", {})).entities);
    return { client, view };
  };
  try {
    await exercisePi(root, open, (text) => lines.push(text));
  } finally {
    await close?.();
  }
  expect(lines).toEqual([
    "Pi 1.10.0 ready with full access enforced by the agent",
    "Passed reply",
    "Passed command",
    expect.stringMatching(/^Passed stop in /),
    "Passed edit",
    "Passed resume",
    "Passed untrusted context",
    "Passed untrusted session storage",
  ]);
}, 20000);

test("file checks identify each changed file without printing secrets or hashes", async () => {
  const before = await piHashes(home);
  const lines: string[] = [];
  expect(comparePiFiles(before, before, (text) => lines.push(text))).toBe(true);
  const files = ["settings.json", "auth.json", "trust.json", "mcp.json"];
  for (const name of files) await writeFile(join(home, name), "synthetic-private");
  const after = await piHashes(home);
  expect(comparePiFiles(before, after, (text) => lines.push(text))).toBe(false);
  expect(lines).toEqual([
    ...files.map((name) => name + " unchanged"),
    ...files.map((name) => name + " changed"),
  ]);
  await writeFile(join(home, "auth.json"), "replacement");
  expect(comparePiFiles(after, await piHashes(home), () => {})).toBe(false);
});

test("the report counts dropped types and tools, and names a resumed session once", () => {
  const output: string[] = [];
  const log = [
    { type: "response", command: "get_state", success: true, data: { sessionId: "s" } },
    { piDropped: "tool_execution_end", toolName: "x", args: "secret" },
  ]
    .map((record) => "time session " + JSON.stringify(record))
    .join("\n");
  piHistory([log, log], (line) => output.push(line));
  expect(output).toEqual([
    'Pi history IDs "s"',
    "No Pi extension dialog received",
    'Dropped record "tool_execution_end" × 2',
    'Dropped tool "x" × 2',
  ]);
});

test("resume fails on missing or repeated history and a missing word", () => {
  const before: TimelineItem = {
    kind: "agent",
    id: "a",
    seq: 1,
    rev: 1,
    time: 1,
    text: "hello",
    model: null,
    author: "Pi",
    streaming: false,
  };
  const user: TimelineItem = { kind: "user", id: "b", seq: 2, rev: 2, time: 2, text: "question" };
  const answer = { ...before, id: "c", seq: 3, text: "blue" };
  expect(resumed([before], [before, user, answer])).toBe(true);
  expect(resumed([before], [user, answer])).toBe(false);
  expect(resumed([before], [before, user, before, answer])).toBe(false);
  expect(
    resumed([before], [before, user, { ...before, id: "fresh", seq: 3 }, { ...answer, seq: 4 }]),
  ).toBe(false);
  expect(resumed([before], [before, user, { ...answer, text: "red" }])).toBe(false);
});

test("the history report names a tool beyond the turn limit", () => {
  const lines: string[] = [];
  const output: string[] = [];
  const pi = new PiConversation(
    {
      reference: undefined,
      rawLog: (line) => lines.push("time session " + line),
      report: () => {},
      drop: () => {},
      log: () => {},
    },
    new PassThrough(),
    new TestClock(),
    () => {},
  );
  pi.start("test");
  pi.line(
    JSON.stringify({
      type: "response",
      command: "get_state",
      success: true,
      id: "1",
      data: { sessionId: "ref" },
    }),
  );
  pi.line(
    JSON.stringify({
      type: "response",
      command: "prompt",
      success: true,
      id: "3",
      data: { disposition: "started" },
    }),
  );
  for (let i = 0; i <= 1000; i++)
    pi.line(
      JSON.stringify({
        type: "tool_execution_start",
        toolName: "read",
        toolCallId: String(i),
        args: { path: "file" },
      }),
    );
  pi.close();
  piHistory([lines.join("\n")], (line) => output.push(line));
  expect(output).toContain('Dropped record "tool_execution_start" × 1');
  expect(output).toContain('Dropped tool "read" × 1');
});

const compactionCases = {
  before: "before=missing",
  after: "after=missing",
  refused: "Nothing to compact",
  idle: "Nothing to compact",
  failed: "Nothing to compact",
  broken: "provider unavailable",
  state: "state=error",
  duplicate: "items=2",
  absent: "items=0",
  auto: "trigger=auto",
  cancelled: "status=cancelled",
  "stopped-refusal": "state=stopped",
  "error-incomplete": "before=missing",
  timeout: "wait expired",
};
test.each([
  ...Object.keys(compactionCases),
  "pi",
  "pi-old",
  "negative",
  "chosen",
  "ignored",
  "queued",
  "reopen",
  "vision",
])(
  "the separate conversation check uses %s and spends no turn on outdated Pi",
  async (setup) => {
    if (setup === "negative") await writeFile(join(home, "negative"), "");
    const server = await start(setup === "pi-old" ? setup : "pi");
    const view = new CheckView(
      setup === "chosen" ? "other/reason/v2" : setup === "vision" ? "example/vision" : undefined,
    );
    if (setup === "ignored") {
      const apply = view.applyItems.bind(view);
      vi.spyOn(view, "applyItems").mockImplementation((items) =>
        apply(items.filter((i) => i.kind !== "agent" || i.text !== "blue")),
      );
    }
    const expected = Object.entries(compactionCases).find(([name]) => name === setup)?.[1];
    if (expected) {
      const wait = view.waitFor.bind(view);
      vi.spyOn(view, "waitFor").mockImplementation(async (name, ms, done) => {
        await wait(name, ms, done);
        if (name !== "compaction") return;
        if (setup === "timeout") throw new Error("wait expired");
        if (setup === "idle") vi.spyOn(view, "state", "get").mockReturnValueOnce("idle");
        if (setup === "stopped-refusal")
          vi.spyOn(view, "state", "get").mockReturnValueOnce("stopped");
        if (
          setup === "state" ||
          setup === "failed" ||
          setup === "broken" ||
          setup === "error-incomplete"
        )
          vi.spyOn(view, "state", "get").mockReturnValueOnce("error");
        const after = view.itemsAfter.bind(view);
        vi.spyOn(view, "itemsAfter").mockImplementationOnce((seq) => {
          const item = after(seq).find((i) => i.kind === "compaction");
          if (!item || setup === "absent") return [];
          switch (setup) {
            case "duplicate":
              return [item, item];
            case "error-incomplete":
            case "before":
              return [{ ...item, tokensBefore: null }];
            case "after":
              return [{ ...item, tokensAfter: null }];
            case "auto":
              return [{ ...item, trigger: "auto" }];
            case "cancelled":
              return [{ ...item, status: "cancelled", error: "Nothing to compact" }];
            case "stopped-refusal":
            case "idle":
            case "failed":
            case "refused":
              return [{ ...item, status: "failed", error: "Nothing to compact" }];
            case "broken":
              return [
                {
                  ...item,
                  status: "failed",
                  error:
                    "provider unavailable\ntoken=private " + "x".repeat(43) + " retry".repeat(40),
                },
              ];
            default:
              return [item];
          }
        });
      });
    }
    const connection = await connectToServer(socketPath, view, "pi-conversation-check");
    const lines: string[] = [];
    try {
      const { client } = connection;
      view.applyEntities((await client.call("directory.subscribe", {})).entities);
      const call = client.call.bind(client);
      const calls = vi.spyOn(client, "call");
      if (setup === "queued" || setup === "reopen") {
        let pending = true;
        calls.mockImplementation(async (method, params, options) => {
          if (method === "sessions.queue" && pending)
            return {
              entries: [
                { id: "blue", at: 1, kind: "follow-up", text: "Also reply with the word blue." },
              ],
            };
          if (method === "sessions.unqueue" && pending) {
            pending = false;
            if (setup === "reopen") throw new Error("Could not remove follow-up");
            return {};
          }
          return call(method, params, options);
        });
        const apply = view.applyItems.bind(view);
        vi.spyOn(view, "applyItems").mockImplementation((items) =>
          apply(items.filter((i) => i.kind !== "user" || !i.text.includes("blue"))),
        );
      }
      const run = exercisePiConversation(root, { client, view }, (line) => lines.push(line), {
        program: piStandIn(),
        env: { HOME: home },
        store: join(home, "pi-sessions"),
      });
      if (expected) {
        const skipped = ["before", "after", "refused", "idle", "failed"].includes(setup);
        if (skipped) await run;
        else await expect(run).rejects.toThrow("conversation check failed");
        const verdict = lines.at(-5)!;
        expect(verdict).toContain(
          skipped ? "unverified: Pi did not compact (" : "FAIL manual compaction:",
        );
        expect(verdict).toContain(expected);
        expect(verdict).not.toContain("\n");
        if (setup === "broken") {
          expect(verdict).toHaveLength(200);
          expect(verdict).not.toMatch(/private|x{43}/u);
        }
        expect(lines.slice(-4)).toEqual([
          "Reply model Reason",
          "Context 200 of 2000",
          "Commands example, quick, skill:demo",
          "Passed image and file",
        ]);
        return;
      }
      if (setup === "pi-old") {
        await expect(run).rejects.toThrow("outdated");
        expect(server.stderr()).not.toContain("Started the agent process");
        return;
      }
      if (setup === "negative") {
        await expect(run).rejects.toThrow("Pi did not reply ok.");
        return;
      }
      if (setup === "queued" || setup === "reopen") {
        await expect(run).rejects.toThrow("steering check failed");
        expect(lines.join(" ")).not.toContain("further tools");
        expect(lines).toContain("Passed stop with an untaken steer");
        expect(lines).toContain("Passed image and file");
        expect(calls.mock.calls.filter(([m]) => m === "sessions.start")).toHaveLength(
          setup === "queued" ? 1 : 2,
        );
        return;
      }
      if (setup === "ignored") {
        await expect(run).rejects.toThrow("steering check failed");
        expect(lines).toContain("Passed stop with an untaken steer");
        expect(lines).toContain("Passed image and file");
        return;
      }
      await run;
      if (setup === "vision") {
        expect(lines).toContain("Passed image and file");
        expect(calls.mock.calls.some(([m]) => m === "sessions.setModel")).toBe(false);
        return;
      }
      if (setup === "chosen") {
        expect(lines).toContain("Model switch skipped: one model chosen");
        expect(lines.filter((line) => line.startsWith("Reply model"))).toEqual([
          "Reply model Reason",
          "Reply model Reason",
        ]);
        expect(lines).toContain("Attachments unavailable. No image model.");
        expect(calls.mock.calls.find(([m]) => m === "sessions.start")?.[1]).toMatchObject({
          model: "other/reason/v2",
        });
        expect(calls.mock.calls.some(([m]) => m === "sessions.setModel")).toBe(false);
        return;
      }
      expect(lines).toEqual([
        "Listed 3 models without changing history or settings",
        "Reply model Vision",
        "Reply model Reason",
        "Note: 3 further tools completed after the steer.",
        "Passed steering after the first tool",
        "Passed stop with an untaken steer",
        "Compacted 3200 to 420 tokens",
        "Reply model Reason",
        "Context 200 of 2000",
        "Commands example, quick, skill:demo",
        "Passed image and file",
      ]);
    } finally {
      connection.close();
      await stop(server);
    }
  },
  20000,
);

test("the report detects a stand-in dialog without quoting it or answering it", async () => {
  await start("pi");
  const client = await connect();
  const session = await startSession(client, "pi");
  await client.client.call("sessions.send", { session, text: "ui" });
  await waitForOpenRequests(client, session);
  const lines: string[] = [];
  piHistory([await readFile(join(dataDir, "logs/agents.log"), "utf8")], (line) => lines.push(line));
  expect(lines).toContain("Received a Pi extension dialog");
  expect(lines.join(" ")).not.toMatch(/Continue|Notice/);
  expect((await waitForOpenRequests(client, session))[0]?.outcome).toBe("open");
});

test.each(["x".repeat(70000), "first\u2028second", "short"])(
  "the report identifies dialog %# without interpreting its contents",
  (title) => {
    const f = fixture();
    f.running();
    f.send({
      type: "extension_ui_request",
      method: "input",
      id: "q",
      title,
      piDropped: "private diagnostic",
      toolName: "private tool",
    });
    expect(f.events.at(-1)?.type).toBe("request");
    expect(JSON.parse(f.raw.at(-1)!)).toEqual({ type: "extension_ui_request", method: "input" });
    const output: string[] = [];
    piHistory([f.raw.map((line) => "time session " + entryText(line)).join("\n")], (line) =>
      output.push(line),
    );
    expect(output).toContain("Received a Pi extension dialog");
    expect(output).toContain("No dropped records or tools");
    expect(output.join(" ")).not.toContain("private");
  },
);

test("dialog fields in an older raw log are not diagnostic messages", () => {
  const lines: string[] = [];
  const dialog = {
    type: "extension_ui_request",
    method: "input",
    id: "q",
    title: "Name",
    piDropped: "private diagnostic",
    toolName: "private tool",
  };
  piHistory(["time session " + JSON.stringify(dialog)], (line) => lines.push(line));
  expect(lines).toContain("Received a Pi extension dialog");
  expect(lines).toContain("No dropped records or tools");
  expect(lines.join(" ")).not.toContain("private");
});

test("a late reply to the stand-in's expired question cannot settle the turn twice", async () => {
  const program = piStandIn();
  const child = spawn(program.command, program.args, { cwd: root, env: { HOME: home } });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout });
  let settlements = 0;
  lines.on("line", (line) => {
    const record = JSON.parse(line) as { type: string };
    if (record.type === "agent_settled" && ++settlements === 1)
      child.stdin.end(
        JSON.stringify({ type: "extension_ui_response", id: "question-0", value: "late" }) + "\n",
      );
  });
  try {
    child.stdin.write(JSON.stringify({ type: "prompt", id: "p", message: "ask-timeout" }) + "\n");
    child.stdin.write(JSON.stringify({ type: "get_state", id: "s" }) + "\n");
    expect(await withTimeout(closed, 10000, "the stand-in to exit")).toEqual([0, null]);
    expect(settlements).toBe(1);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}, 15000);

test.each(["pi", "pi-old", "negative", "chosen", "ignored"])(
  "the separate usage check requires a ready Pi, one model and a reported cost (%s)",
  async (setup) => {
    if (setup === "negative") await writeFile(join(home, "negative"), "");
    const server = await start(setup === "pi-old" ? setup : "pi");
    const view = new CheckView(setup === "chosen" ? "example/vision" : undefined);
    if (setup === "ignored") {
      const apply = view.applyItems.bind(view);
      vi.spyOn(view, "applyItems").mockImplementation((items) =>
        apply(items.filter((i) => i.kind !== "agent" || i.text !== "blue")),
      );
    }
    const connection = await connectToServer(socketPath, view, "pi-usage-check");
    const lines: string[] = [];
    try {
      const { client } = connection;
      view.applyEntities((await client.call("directory.subscribe", {})).entities);
      const calls = vi.spyOn(client, "call");
      const run = exercisePiUsage(root, { client, view }, (line) => lines.push(line));
      if (setup === "pi-old") {
        await expect(run).rejects.toThrow("outdated");
        expect(server.stderr()).not.toContain("Started the agent process");
      } else if (setup === "negative") {
        await expect(run).rejects.toThrow("a cost reported by Pi");
      } else {
        await run;
        expect(lines).toEqual([
          "Passed reply",
          "Pi 1.10.0 example/vision used 10 input, 4 output, 2 cache read and 1 cache write tokens for 3 millionths of a dollar.",
        ]);
      }
      if (setup !== "pi-old") {
        expect(
          calls.mock.calls.filter(
            ([method]) => method === "sessions.rename" || method === "sessions.send",
          ),
        ).toEqual([
          ["sessions.rename", expect.objectContaining({ title: "Pi usage check" })],
          ["sessions.send", expect.objectContaining({ text: "Return just ok." })],
        ]);
      }
    } finally {
      connection.close();
      await stop(server);
    }
    await expect(readFile(join(home, "title-calls"))).rejects.toMatchObject({ code: "ENOENT" });
  },
  20000,
);

test("a steer answered after one completed tool needs no further commands", () => {
  const text = "Also reply with the word blue.";
  const items = [
    { kind: "user", text: "Perform three separate shell commands" },
    { kind: "tool", status: "done", seq: 2, rev: 2 },
    { kind: "user", text, seq: 3 },
    { kind: "agent", text: "blue" },
    { kind: "turn-end", outcome: "done" },
  ] as TimelineItem[];
  expect(steerResult(items, text)).toEqual({ answered: true, remaining: 0 });
  for (const status of ["running", "failed"] as const)
    expect(
      steerResult(
        items.map((i) => (i.kind === "tool" ? { ...i, status } : i)),
        text,
      ).answered,
    ).toBe(false);
  expect(
    steerResult(
      items.map((i) => (i.kind === "agent" ? { ...i, text: "blueberry" } : i)),
      text,
    ).answered,
  ).toBe(false);
  expect(
    steerResult(
      items.map((i) => (i.kind === "tool" ? { ...i, rev: 4 } : i)),
      text,
    ).answered,
  ).toBe(false);
  for (const order of [
    [1, 2, 3, 4],
    [0, 1, 2, 2, 3, 4],
    [0, 1, 2, 4],
    [0, 1, 3, 2, 4],
    [0, 1, 4, 2, 3],
    [0, 2, 1, 3, 4],
    [0, 1, 3, 4],
  ])
    expect(
      steerResult(
        order.map((i) => items[i]),
        text,
      ).answered,
    ).toBe(false);
});
