import { reportedChild } from "./codex-subagents-check.ts";
import { judgeUsage, codexProcesses } from "./codex-usage-check.ts";
import { TestClock } from "../apps/server/src/test-sessions.ts";
import { codexStandIn, codexStandInVersion } from "../apps/server/src/test-setups.ts";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { CodexToolsLog, checkResume, checkSecretReply } from "./codex-tools-check.ts";
import { quote } from "../apps/server/src/log.ts";
import { untrustedText } from "../apps/server/src/codex.ts";
import { expectedAnswer, judgeAccess, judgeApprovalStep } from "./codex-approvals-check.ts";
import {
  judgeReply,
  judgeSteer,
  judgeStop,
  judgeCompact,
  judgeStart,
  judgeReceipt,
  judgeMeter,
  selectModels,
} from "./codex-conversation-check.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type {
  Result,
  ClientConnection,
  Entity,
  ItemContent,
  SessionState,
  TimelineItem,
} from "../packages/protocol/src/index.ts";
import { CheckView } from "./claude-code-check.ts";
import type { SignalSource } from "./smoke-server.ts";
import {
  checkAgentsList,
  checkCommand,
  checkConfigUnchanged,
  checkResumeAfterRestart,
  codexConfigPath,
  contentKey,
  fetchTimeline,
  formatCodexReport,
  hashConfig,
  judgeProbe,
  newWord,
  prompts,
  readCodexRawLog,
  runCodexCheck,
  privateCheckLine,
  runCodexChecks,
  runProbe,
  tallyCodexDropped,
  type CodexLogEntry,
  type CodexTally,
} from "./codex-check.ts";

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-cxt-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

let counter = 0;
const item = (content: ItemContent, id = `i${++counter}`): TimelineItem => ({
  id,
  seq: ++counter,
  rev: ++counter,
  time: 0,
  ...content,
});
const agent = (text: string, id?: string) =>
  item({ kind: "agent", author: "Codex", model: null, text, streaming: false }, id);
const user = (text: string) => item({ kind: "user", text, attachments: [] });
const command = (exitCode: number | null, status: "done" | "running" | "failed" = "done") =>
  item({
    kind: "tool",
    tool: {
      kind: "command",
      command: "cat notes.txt",
      output: "one",
      outputTruncated: false,
      exitCode,
    },
    status,
    duration: null,
  });
const failedTurn = () =>
  item({ kind: "turn-end", outcome: "failed", error: "Not signed in\nmore" });

describe("the configuration file", () => {
  test("is in CODEX_HOME when it is set, and otherwise in .codex of the home folder", () => {
    expect(codexConfigPath({ CODEX_HOME: "/a/b", HOME: "/h" })).toBe("/a/b/config.toml");
    expect(codexConfigPath({ CODEX_HOME: "", HOME: "/h" })).toBe("/h/.codex/config.toml");
    expect(codexConfigPath({ HOME: "/h" })).toBe("/h/.codex/config.toml");
  });

  test("a file is hashed by its bytes, a missing one counts as a value, and a file that cannot be read has its own", async () => {
    const file = join(root, "config.toml");
    expect(await hashConfig(file)).toBe("absent");
    writeFileSync(file, "model = 1\n");
    const first = await hashConfig(file);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashConfig(file)).toBe(first);
    writeFileSync(file, "model = 2\n");
    expect(await hashConfig(file)).not.toBe(first);
    mkdirSync(join(root, "dir"));
    expect(await hashConfig(join(root, "dir"))).toBe("unreadable: EISDIR");
  });

  test("an unchanged file passes, and any difference fails and names both values", () => {
    const unchanged = checkConfigUnchanged("/c", "abc", "abc");
    expect(unchanged.passed).toBe(true);
    expect(unchanged.reason).toContain("held the same bytes before and after (abc)");
    const absent = checkConfigUnchanged("/c", "absent", "absent");
    expect(absent.passed).toBe(true);
    expect(absent.reason).toContain("held nothing before and after (absent)");
    const changed = checkConfigUnchanged("/c", "absent", "abc");
    expect(changed.passed).toBe(false);
    expect(changed.reason).toContain("CHANGED");
    expect(changed.reason).toContain("absent");
    expect(changed.reason).toContain("abc");
    expect(checkConfigUnchanged("/c", "abc", "def").passed).toBe(false);
  });

  test("a file that cannot be read, before, after or both, fails", () => {
    const unreadable = "unreadable: EACCES";
    for (const [before, after] of [
      [unreadable, unreadable],
      [unreadable, "abc"],
      ["abc", unreadable],
    ] as const) {
      const result = checkConfigUnchanged("/c", before, after);
      expect(result.passed).toBe(false);
      expect(result.reason).toContain("could not be read");
    }
  });
});

describe("the judges", () => {
  const modes = ["ask", "accept-edits", "auto", "full-access"].map((mode) => ({
    mode,
    enforcedBy: "agent",
  }));

  test("agents.list passes for Codex ready, with a version and four agent-enforced modes", () => {
    const result = checkAgentsList([
      { id: "claudecode", state: "missing", version: null },
      { id: "codex", state: "ready", version: "0.177.1", permissionModes: modes },
    ]);
    expect(result).toEqual({
      name: "turn 1: agents.list shows Codex",
      passed: true,
      reason: "ready, version 0.177.1, all four modes enforced by the agent",
    });
  });

  test.each([
    [
      "no codex",
      [{ id: "claudecode", state: "ready", version: "1.0.0", permissionModes: modes }],
      "no codex",
    ],
    [
      "a state that is not ready",
      [{ id: "codex", state: "signed-out", version: "0.177.1", permissionModes: modes }],
      "signed-out",
    ],
    [
      "no version",
      [{ id: "codex", state: "ready", version: null, permissionModes: modes }],
      "no version",
    ],
    [
      "no modes",
      [{ id: "codex", state: "ready", version: "0.177.1" }],
      "four agent-enforced modes",
    ],
    [
      "another mode too",
      [
        {
          id: "codex",
          state: "ready",
          version: "0.177.1",
          permissionModes: [...modes, { mode: "ask", enforcedBy: "agent" }],
        },
      ],
      "four agent-enforced modes",
    ],
    [
      "a mode enforced by the server",
      [
        {
          id: "codex",
          state: "ready",
          version: "0.177.1",
          permissionModes: [{ mode: "full-access", enforcedBy: "server" }],
        },
      ],
      "four agent-enforced modes",
    ],
  ])("agents.list fails for %s", (_name, agents, text) => {
    const result = checkAgentsList(agents);
    expect(result.passed).toBe(false);
    expect(result.reason).toContain(text);
  });

  test("a command passes when it is done with exit code 0 and the state is done", () => {
    expect(checkCommand([command(0), agent("ok")], "done")).toEqual({
      name: "turn 2: a command",
      passed: true,
      reason: "a command item, done, with exit code 0",
    });
  });

  test.each([
    ["no command", [agent("ok")], "done", "no command item"],
    ["a command that is still running", [command(null, "running")], "done", "running"],
    ["a command with exit code 1", [command(1)], "done", "exit code 1"],
    ["a command that failed", [command(0, "failed")], "done", "failed"],
    ["a turn that did not end done", [command(0)], "error", "the state was error"],
  ] as const)("a command fails for %s", (_name, items, state, text) => {
    const result = checkCommand(items, state as SessionState);
    expect(result.passed).toBe(false);
    expect(result.reason).toContain(text);
  });

  test("a failed turn never prints the error text", () => {
    expect(checkCommand([failedTurn()], "error").reason).not.toContain(
      "the turn failed: Not signed in",
    );
  });
});

describe("the check after the restart", () => {
  const earlier = [user("one"), agent("ok", "a1"), command(0), user("two")];

  test("passes when a new agent item holds the new word and nothing is repeated", () => {
    const after = [...earlier, user("what"), agent(`It was ${newWord}.`)];
    expect(checkResumeAfterRestart(earlier, after, "done").passed).toBe(true);
  });

  test("the word counts in any case, but not inside another word", () => {
    expect(
      checkResumeAfterRestart(earlier, [...earlier, agent(newWord.toUpperCase())], "done").passed,
    ).toBe(true);
    expect(
      checkResumeAfterRestart(earlier, [...earlier, agent(`${newWord}s`)], "done").passed,
    ).toBe(false);
    expect(
      checkResumeAfterRestart(earlier, [...earlier, agent("another")], "done").reason,
    ).toContain(`no new agent item holding the word ${newWord}`);
  });

  test("the word in an earlier item is not the reply", () => {
    const before = [...earlier, agent(newWord)];
    expect(checkResumeAfterRestart(before, before, "done").passed).toBe(false);
  });

  test("fails when an item id is in the timeline twice", () => {
    const duplicate = earlier[1] as TimelineItem;
    const result = checkResumeAfterRestart(
      earlier,
      [...earlier, duplicate, agent(newWord)],
      "done",
    );
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("1 timeline item id(s) appear twice");
  });

  test("fails when the content of an earlier item comes again under a new id", () => {
    const replayed = agent("ok");
    const result = checkResumeAfterRestart(earlier, [...earlier, replayed, agent(newWord)], "done");
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("1 earlier item content(s) appear again");
  });

  test("a replayed command or edit is found as well, and the user's own messages are not counted", () => {
    const again = checkResumeAfterRestart(
      earlier,
      [...earlier, command(0), agent(newWord)],
      "done",
    );
    expect(again.reason).toContain("1 earlier item content(s) appear again");
    const asked = checkResumeAfterRestart(
      earlier,
      [...earlier, user("two"), agent(newWord)],
      "done",
    );
    expect(asked.passed).toBe(true);
  });

  test("fails when the state is not done, without repeating the turn's error", () => {
    const result = checkResumeAfterRestart(
      earlier,
      [...earlier, failedTurn(), agent(newWord)],
      "error",
    );
    expect(result.passed).toBe(false);
    expect(result.reason).not.toContain("Not signed in");
  });

  test("the content of an item leaves out its envelope", () => {
    const first = agent("same");
    const second = agent("same");
    expect(first.id).not.toBe(second.id);
    expect(contentKey(first)).toBe(contentKey(second));
    expect(contentKey(agent("other"))).not.toBe(contentKey(first));
    expect(contentKey(user("x"))).toBeUndefined();
    expect(contentKey(failedTurn())).toBeUndefined();
  });
});

describe("fetchTimeline", () => {
  test("reads the pages from the newest back, and gives the items oldest first", async () => {
    const all = Array.from({ length: 6 }, (_, index) => ({
      ...agent(`m${index}`),
      seq: index + 1,
    }));
    const asked: unknown[] = [];
    const client = {
      call: async (_method: string, params: { before?: number }) => {
        asked.push(params.before);
        const below = all.filter((one) => params.before === undefined || one.seq < params.before);
        const page = below.slice(-2);
        return { items: page, older: below.length > page.length };
      },
    } as unknown as Pick<ClientConnection, "call">;
    const items = await fetchTimeline(client, "s1");
    expect(items.map((one) => one.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(asked).toEqual([undefined, 5, 3]);
  });
});

describe("the judgement of the probe", () => {
  test("passes for Codex's own error, and prints its code and the expected prefix", () => {
    const result = judgeProbe({
      kind: "error",
      code: -32600,
      message: "no rollout found for thread id 1234",
    });
    expect(result.passed).toBe(true);
    expect(result.reason).toContain("-32600");
    expect(result.reason).not.toContain("1234");
    expect(result.reason).toContain("begins with");
    expect(result.reason).toContain(": yes");
  });

  test("fails for another message, and says it does not begin so", () => {
    const result = judgeProbe({ kind: "error", code: -32603, message: "thread not found: 1" });
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("-32603");
    expect(result.reason).toContain(": no");
  });

  test("fails when Codex resumed the thread, or the probe could not ask", () => {
    expect(judgeProbe({ kind: "resumed" }).passed).toBe(false);
    expect(judgeProbe({ kind: "failed", reason: "no answer within 30 s" })).toMatchObject({
      passed: false,
      reason: "no answer within 30 s",
    });
  });
});

function program(name: string, body: string): string {
  const path = join(root, name);
  writeFileSync(path, `#!${process.execPath}\n${body}`);
  chmodSync(path, 0o755);
  return path;
}

describe("the probe", () => {
  const answerer = (second: string) => `
const fs = require("node:fs");
fs.writeFileSync(process.env.PID_FILE, process.pid + "\\n");
fs.writeFileSync(process.env.ARGS_FILE, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
let buffer = "";
process.stdin.setEncoding("utf8").on("data", (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    fs.appendFileSync(process.env.LOG_FILE, JSON.stringify(message) + "\\n");
    if (message.id === 1) process.stdout.write(JSON.stringify({ id: 1, result: {} }) + "\\n");
    if (message.id === 2) ${second}
  }
});
`;
  const files = () => ({
    PID_FILE: join(root, "pid"),
    ARGS_FILE: join(root, "args"),
    LOG_FILE: join(root, "log"),
  });
  const options = (command: string, extra = {}) => ({
    command,
    folder: root,
    env: { ...process.env, ...files() },
    timeoutMs: 20_000,
    ...extra,
  });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (caught) {
      if ((caught as NodeJS.ErrnoException).code !== "ESRCH") throw caught;
      return false;
    }
  };

  test("sends initialize, then initialized, then thread/resume of a thread id that is a UUID, and gives Codex's error", async () => {
    const command = program(
      "answers",
      answerer(
        `process.stdout.write(JSON.stringify({ id: 2, error: { code: -32600, message: "no rollout found for thread id " + message.params.threadId } }) + "\\n");`,
      ),
    );
    const outcome = await runProbe(options(command));
    const log = readFileSync(files().LOG_FILE, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map(
        (line) => JSON.parse(line) as Record<string, unknown> & { params?: { threadId?: string } },
      );
    expect(log.map((message) => message.method)).toEqual([
      "initialize",
      "initialized",
      "thread/resume",
    ]);
    const threadId = log[2]?.params?.threadId ?? "";
    expect(threadId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(outcome).toEqual({
      kind: "error",
      code: -32600,
      message: `no rollout found for thread id ${threadId}`,
    });
    expect(JSON.parse(readFileSync(files().ARGS_FILE, "utf8"))).toEqual({
      args: ["app-server", "--listen", "stdio://"],
      cwd: root,
    });
    expect(log.some((message) => message.method === "thread/start")).toBe(false);
    const pid = Number(readFileSync(files().PID_FILE, "utf8"));
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 20_000 });
  });

  test("a thread that is resumed is reported as such", async () => {
    const command = program(
      "resumes",
      answerer(`process.stdout.write(JSON.stringify({ id: 2, result: { thread: {} } }) + "\\n");`),
    );
    expect(await runProbe(options(command))).toEqual({ kind: "resumed" });
  });

  test("a program that never answers fails at the limit, and its process is ended", async () => {
    const command = program("silent", answerer("{}"));
    const outcome = await runProbe(options(command, { timeoutMs: 600 }));
    expect(outcome).toEqual({ kind: "failed", reason: "no answer within 0.6 s" });
    const pid = Number(readFileSync(files().PID_FILE, "utf8"));
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 20_000 });
  });

  test("an abort fails it at once, and ends the process", async () => {
    const command = program("aborted", answerer("{}"));
    const stop = new AbortController();
    const pending = runProbe(options(command, { signal: stop.signal }));
    await vi.waitFor(
      () => {
        expect(readFileSync(files().PID_FILE, "utf8").endsWith("\n")).toBe(true);
      },
      { timeout: 20_000 },
    );
    stop.abort();
    expect(await pending).toEqual({ kind: "failed", reason: "the probe was stopped" });
    const pid = Number(readFileSync(files().PID_FILE, "utf8"));
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 20_000 });
  });

  test("a program that exits at once fails, and so does one that cannot be started", async () => {
    const quits = program("quits", "process.exit(3);\n");
    expect(await runProbe(options(quits))).toEqual({
      kind: "failed",
      reason: "the process ended before it answered",
    });
    const outcome = await runProbe(options(join(root, "nothing")));
    expect(outcome.kind).toBe("failed");
  });

  test("an initialize that fails is reported", async () => {
    const command = program(
      "refuses",
      `process.stdin.once("data", () => process.stdout.write(JSON.stringify({ id: 1, error: { message: "no" } }) + "\\n"));\nprocess.stdin.resume();\n`,
    );
    expect(await runProbe(options(command))).toEqual({
      kind: "failed",
      reason: "initialize failed",
    });
  });
});

const line = (session: string, text: string) => `2026-01-01T00:00:00.000Z ${session} ${text}`;
const sentLine = (session: string, message: unknown) =>
  line(session, `sent: ${JSON.stringify(message)}`);

describe("readCodexRawLog", () => {
  test("reads what Codex wrote, what the adapter sent, batches, and counts the rest", () => {
    const file = [
      sentLine("s1", { id: 1, method: "initialize", params: {} }),
      line("s1", JSON.stringify({ id: 1, result: {} })),
      line("s1", "stderr: warning text"),
      line("s2", JSON.stringify([{ method: "a" }, { method: "b" }, 5])),
      line(
        "s1",
        `${JSON.stringify({ method: "x", params: { pad: "p".repeat(100) } }).slice(0, 50)}…`,
      ),
      line("s1", "(a line over 16 MiB was left out)"),
      line("s1", "junk that is not json"),
      "garbage",
      "",
    ].join("\n");
    const reading = readCodexRawLog([file]);
    expect(
      reading.entries.map(({ session, fromAdapter, message }) => [
        session,
        fromAdapter,
        message.method ?? "response",
      ]),
    ).toEqual([
      ["s1", true, "initialize"],
      ["s1", false, "response"],
      ["s2", false, "a"],
      ["s2", false, "b"],
    ]);
    expect(reading).toMatchObject({ stderrLines: 1, cutEntries: 1, otherEntries: 4 });
  });

  test("reads the rotated file before the current one, in the order given", () => {
    const reading = readCodexRawLog([
      `${line("s1", '{"method":"old"}')}\n`,
      `${line("s1", '{"method":"new"}')}\n`,
    ]);
    expect(reading.entries.map(({ message }) => message.method)).toEqual(["old", "new"]);
  });

  test("a line of the adapter's that is cut is counted as cut, not as a message", () => {
    const reading = readCodexRawLog([line("s1", `sent: {"id":1,"method":"x","params":{"p":"ppp…`)]);
    expect(reading).toMatchObject({ entries: [], cutEntries: 1 });
  });
});

describe("tallyCodexDropped", () => {
  const sent = (session: string, id: number, method: string): CodexLogEntry => ({
    session,
    fromAdapter: true,
    message: { id, method, params: {} },
  });
  const answer = (session: string, id: number, result: unknown): CodexLogEntry => ({
    session,
    fromAdapter: false,
    message: { id, result: result as never },
  });
  const note = (session: string, method: string, params: unknown): CodexLogEntry => ({
    session,
    fromAdapter: false,
    message: { method, params: params as never },
  });
  const thread = "th-1";
  const turn = "turn-1";
  const opened = (session: string, id: number, method: string, policy = "never") => [
    sent(session, id, method),
    answer(session, id, {
      thread: { id: thread },
      model: "gpt",
      approvalPolicy: policy,
      sandbox: { type: "dangerFullAccess" },
    }),
  ];
  const turnStarted = (session: string, id: number) => [
    sent(session, id, "turn/start"),
    answer(session, id, { turn: { id: turn, status: "inProgress", items: [], error: null } }),
  ];
  const itemNote = (method: string, item: unknown, id = thread) =>
    note("s1", method, { threadId: id, turnId: turn, item });

  const entries: CodexLogEntry[] = [
    ...opened("s1", 2, "thread/start"),
    ...turnStarted("s1", 3),
    note("s1", "thread/tokenUsage/updated", { threadId: thread }),
    note("s1", "thread/tokenUsage/updated", { threadId: thread }),
    itemNote("item/started", { type: "userMessage", id: "u" }),
    itemNote("item/completed", { type: "userMessage", id: "u" }),
    itemNote("item/started", { type: "agentMessage", id: "m", text: "" }),
    note("s1", "item/agentMessage/delta", {
      threadId: thread,
      turnId: turn,
      itemId: "m",
      delta: "x",
    }),
    itemNote("item/completed", { type: "agentMessage", id: "m", text: "x" }),
    itemNote("item/started", { type: "hologram", id: "h" }),
    itemNote("item/started", { type: "agentMessage", id: "other", text: "" }, "elsewhere"),
    note("s1", "brand/new", {}),
    { session: "s1", fromAdapter: false, message: { id: 9, method: "item/tool/call", params: {} } },
    note("s1", "turn/completed", { threadId: thread, turn: { id: turn, status: "completed" } }),
  ];

  test("does not count a manual compaction or a skills refresh as dropped", () => {
    const tally = tallyCodexDropped([
      ...opened("s1", 2, "thread/start"),
      sent("s1", 3, "thread/compact/start"),
      answer("s1", 3, {}),
      note("s1", "turn/started", { threadId: thread, turn: { id: turn, status: "inProgress" } }),
      itemNote("item/started", { type: "contextCompaction", id: "c" }),
      itemNote("item/completed", { type: "contextCompaction", id: "c" }),
      note("s1", "thread/tokenUsage/updated", {
        threadId: thread,
        turnId: turn,
        tokenUsage: { last: { totalTokens: 10 }, modelContextWindow: 100 },
      }),
      note("s1", "turn/completed", { threadId: thread, turn: { id: turn, status: "completed" } }),
      note("s1", "skills/changed", {}),
    ]);
    expect([...tally.droppedMethods]).toEqual([]);
  });

  test("counts only adapter diagnostics and combines restarts without replaying the wire", () => {
    const tally = tallyCodexDropped(entries, [
      "Codex check count 1 method item/started",
      "Codex check count 3 method item/started",
      "Codex check count 4 item hologram",
      "Codex check count 4 unreadable an item from Codex of an unknown type",
    ]);
    expect([...tally.droppedMethods]).toEqual([["item/started", 4]]);
    expect([...tally.droppedItemTypes]).toEqual([["hologram", 4]]);
    expect([...tally.requests]).toEqual([["item/tool/call", 1]]);
    expect([...tally.unreadable]).toEqual([["an item from Codex of an unknown type", 4]]);
  });

  test("reads the policy and sandbox of each answer to thread/start and thread/resume, and the threads once", () => {
    const tally = tallyCodexDropped([
      ...opened("s1", 2, "thread/start"),
      ...opened("s1", 2, "thread/resume", "on-request"),
    ]);
    expect(tally.answers).toEqual([
      {
        session: "s1",
        method: "thread/start",
        thread,
        approvalPolicy: "never",
        sandbox: "dangerFullAccess",
      },
      {
        session: "s1",
        method: "thread/resume",
        thread,
        approvalPolicy: "on-request",
        sandbox: "dangerFullAccess",
      },
    ]);
    expect(tally.threads).toEqual([thread]);
  });

  test("answers are matched to the requests of their own session", () => {
    const tally = tallyCodexDropped([
      sent("s1", 2, "thread/start"),
      sent("s2", 2, "turn/start"),
      answer("s1", 2, { thread: { id: "a" }, approvalPolicy: "never", sandbox: { type: "x" } }),
      answer("s2", 2, { thread: { id: "b" } }),
    ]);
    expect(tally.threads).toEqual(["a"]);
  });

  test("an item before the turn has an id is shown once the id is known, and is not counted", () => {
    const tally = tallyCodexDropped([
      ...opened("s1", 2, "thread/start"),
      sent("s1", 3, "turn/start"),
      itemNote("item/started", { type: "agentMessage", id: "m", text: "" }),
      itemNote("item/started", { type: "userMessage", id: "u" }),
      answer("s1", 3, { turn: { id: turn } }),
      itemNote("item/completed", { type: "agentMessage", id: "m", text: "x" }),
    ]);
    expect([...tally.droppedMethods]).toEqual([]);
    expect([...tally.droppedItemTypes]).toEqual([]);
  });
});

describe("the report", () => {
  const tally = (): CodexTally => ({
    droppedMethods: new Map([["thread/tokenUsage/updated", 4]]),
    droppedItemTypes: new Map([["userMessage", 2]]),
    requests: new Map(),
    handled: new Map(),
    unreadable: new Map(),
    answers: [
      {
        session: "s1",
        method: "thread/start",
        thread: "t-1",
        approvalPolicy: "never",
        sandbox: "dangerFullAccess",
      },
    ],
    threads: ["t-1"],
  });
  const report = (after = "abc") => ({
    version: "0.177.1",
    results: [
      { name: "turn 1: a reply", passed: true, reason: "fine" },
      { name: "turn 2: a command", passed: false, reason: "no command item" },
    ],
    configPath: "/h/.codex/config.toml",
    configBefore: "abc",
    configAfter: after,
    reading: { entries: [], stderrLines: 3, cutEntries: 1, otherEntries: 2 },
    tally: tally(),
  });

  test("prints the version, each result, what Codex reported, what was dropped, the threads and the raw log", () => {
    const lines = formatCodexReport(report());
    expect(lines[0]).toBe("Codex version: 0.177.1");
    expect(lines).toContain("  pass  turn 1: a reply: fine");
    expect(lines).toContain("  FAIL  turn 2: a command: no command item");
    expect(lines).toContain(
      "  thread/start for thread t-1: approval policy never, sandbox dangerFullAccess",
    );
    expect(lines).toContain("  thread/tokenUsage/updated: 4");
    expect(lines).toContain("  userMessage: 2");
    expect(lines).toContain("Threads left in Codex's history:");
    expect(lines).toContain("  t-1");
    expect(lines.at(-1)).toContain('lines the adapter sent start with "sent: "');
    expect(lines.at(-1)).toContain("1 entries cut at 64 KiB");
  });

  test("a changed configuration file is said at the top, before anything else", () => {
    const lines = formatCodexReport(report("def"));
    expect(lines[0]).toMatch(
      /^FAIL: Codex's configuration file \/h\/\.codex\/config\.toml CHANGED/,
    );
    expect(lines[0]).toContain("abc");
    expect(lines[0]).toContain("def");
    expect(lines[1]).toBe("Codex version: 0.177.1");
  });

  test("with nothing to show says none", () => {
    const lines = formatCodexReport({
      ...report(),
      tally: {
        droppedMethods: new Map(),
        droppedItemTypes: new Map(),
        requests: new Map(),
        handled: new Map(),
        unreadable: new Map(),
        answers: [],
        threads: [],
      },
    });
    expect(lines.filter((one) => one === "  none")).toHaveLength(7);
  });
});

interface Setup {
  home: string;
  programs: string;
  base: string;
  env: NodeJS.ProcessEnv;
  config: string;
}

const scriptedCodex = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const args = process.argv.slice(2);
const home = process.env.HOME;
const statePath = path.join(home, "fake-state.json");
const readState = () => {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { threads: {}, turns: 0 };
  }
};
const writeState = (state) => fs.writeFileSync(statePath, JSON.stringify(state));
const flag = (name) => fs.existsSync(path.join(home, name));

if (args[0] === "--version") {
  console.log("codex-cli 0.177.1");
} else if (args[0] === "login") {
  console.log("Logged in as someone-private@example.com");
} else if (args[0] === "app-server") {
  fs.appendFileSync(path.join(home, "pids"), process.pid + "\\n");
  const head = path.join(process.cwd(), ".git", "HEAD");
  fs.appendFileSync(
    path.join(home, "starts"),
    JSON.stringify({ args, cwd: process.cwd(), head: fs.existsSync(head) ? fs.readFileSync(head, "utf8") : null }) + "\\n",
  );
  const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
  let running;
  const end = (thread, turn, status) =>
    send({ method: "turn/completed", params: { threadId: thread, turn: { id: turn, status, items: [], error: null } } });
  const message = (thread, turn, id, text, pieces) => {
    const item = { type: "agentMessage", id, text: "", phase: null, memoryCitation: null };
    send({ method: "item/started", params: { threadId: thread, turnId: turn, item } });
    for (const piece of pieces ?? [text]) {
      send({ method: "item/agentMessage/delta", params: { threadId: thread, turnId: turn, itemId: id, delta: piece } });
    }
    send({ method: "item/completed", params: { threadId: thread, turnId: turn, item: { ...item, text } } });
  };
  const opened = (id, thread) =>
    send({
      id,
      result: { thread: { id: thread }, model: "gpt-5.4-mini",approvalsReviewer:"user", approvalPolicy: "never", sandbox: { type: "dangerFullAccess" } },
    });
  const play = (thread, turn, text) => {
    if (flag("mutate-config")) {
      fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
      fs.appendFileSync(path.join(home, ".codex", "config.toml"), "# touched\\n");
    }
    send({ method: "thread/tokenUsage/updated", params: { threadId: thread, turnId: turn, tokenUsage: {} } });
    const user = { type: "userMessage", id: "u-" + turn, content: [] };
    send({ method: "item/started", params: { threadId: thread, turnId: turn, item: user } });
    send({ method: "item/completed", params: { threadId: thread, turnId: turn, item: user } });
    if (text.startsWith("Reply with the single word ok")) {
      send({method:"item/started",params:{threadId:thread,turnId:turn,item:{id:"child-opening",type:"subAgentActivity",kind:"started",agentThreadId:"child"}}});
      send({method:"turn/started",params:{threadId:"child",turn:{id:"child-turn",status:"inProgress",rootTurnId:turn}}});
      send({method:"item/started",params:{threadId:thread,turnId:turn,item:{id:"ignored",type:"subAgentActivity",kind:"unknown",agentThreadId:"child"}}});
      if (flag("hang-reply")) {
        running = { thread, turn };
        return;
      }
      message(thread, turn, "m-" + turn, "ok");
    } else if (text.includes("cat notes.txt")) {
      const item = { type: "commandExecution", id: "c-" + turn, command: "cat notes.txt", cwd: process.cwd(), status: "inProgress", aggregatedOutput: null, exitCode: null };
      send({ method: "item/started", params: { threadId: thread, turnId: turn, item } });
      const output = fs.readFileSync(path.join(process.cwd(), "notes.txt"), "utf8");
      send({ method: "item/commandExecution/outputDelta", params: { threadId: thread, turnId: turn, itemId: item.id, delta: output } });
      send({ method: "item/completed", params: { threadId: thread, turnId: turn, item: { ...item, status: "completed", aggregatedOutput: output, exitCode: 0 } } });
      message(thread, turn, "m-" + turn, "done");
    } else if (text.includes("numbers from 1 to 300")) {
      const item = { type: "agentMessage", id: "m-" + turn, text: "", phase: null, memoryCitation: null };
      send({ method: "item/started", params: { threadId: thread, turnId: turn, item } });
      let next = 1;
      const timer = setInterval(() => {
        send({ method: "item/agentMessage/delta", params: { threadId: thread, turnId: turn, itemId: item.id, delta: next++ + "\\n" } });
      }, 20);
      running = { thread, turn, timer };
      return;
    } else if (text.includes("change the word two to")) {
      const word = /to (\\S+) in/.exec(text)[1];
      const file = path.join(process.cwd(), "notes.txt");
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("two", word));
      const state = readState();
      state.threads[thread].word = word;
      writeState(state);
      const item = { type: "fileChange", id: "f-" + turn, status: "inProgress", changes: [{ path: file, kind: { type: "update", move_path: null }, diff: "@@ -1,3 +1,3 @@\\n one\\n-two\\n+" + word + "\\n three\\n" }] };
      send({ method: "item/started", params: { threadId: thread, turnId: turn, item } });
      send({ method: "item/completed", params: { threadId: thread, turnId: turn, item: { ...item, status: "completed" } } });
      message(thread, turn, "m-" + turn, "done");
    } else if (text.includes("word you changed")) {
      message(thread, turn, "m-" + turn, readState().threads[thread].word ?? "none");
      message(thread, turn, "last-" + turn, "Finished now");
    }
    end(thread, turn, "completed");
  };
  const handle = (request) => {
    const { id, method, params } = request;
    if (method === "initialize") send({ id, result: { userAgent: "scripted" } });
    else if (method === "config/read") send({id,result:{config:{},layers:[],origins:{}}});
    else if (method === "mcpServerStatus/list") send({id,result:{data:[{name:params.serverName,runtimeStatus:"connected"}]}});
    else if (method === "model/list") send({id,result:{data:[{model:"gpt-5.4-mini",isDefault:true,defaultReasoningEffort:"low"}],nextCursor:null}});
    else if (method === "skills/list") send({id,result:{data:[{cwd:process.cwd(),skills:[{enabled:true,path:"/test/SKILL.md",name:"bad name"}]}]}});
    else if (method === "thread/unsubscribe") send({id,result:{status:"unsubscribed"}});
    else if (method === "thread/start" && params.ephemeral) opened(id,"temporary");
    else if (method === "thread/start") {
      const state = readState();
      const thread = crypto.randomUUID();
      state.threads[thread] = {};
      writeState(state);
      opened(id, thread);
    } else if (method === "thread/resume") {
      if (readState().threads[params.threadId]) opened(id, params.threadId);
      else send({ id, error: { code: -32600, message: "no rollout found for thread id " + params.threadId } });
    } else if (method === "turn/start") {
      const state = readState();
      const turn = "turn-" + ++state.turns;
      writeState(state);
      send({ id, result: { turn: { id: turn, status: "inProgress", items: [], error: null } } });
      play(params.threadId, turn, params.input[0].text);
    } else if (method === "turn/interrupt") {
      send({ id, result: {} });
      if (running) {
        clearInterval(running.timer);
        end(running.thread, running.turn, "interrupted");
        running = undefined;
      }
    }
  };
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\\n"); at >= 0; at = buffer.indexOf("\\n")) {
      handle(JSON.parse(buffer.slice(0, at)));
      buffer = buffer.slice(at + 1);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
`;

function setup(): Setup {
  const home = join(root, "home");
  const programs = join(root, "programs");
  const base = join(root, "run");
  for (const folder of [home, programs, base, join(root, "tools"), join(root, "empty")]) {
    mkdirSync(folder);
  }
  const codex = join(programs, "codex");
  writeFileSync(codex, scriptedCodex);
  chmodSync(codex, 0o755);
  const shell = join(root, "login-shell");
  const tools = join(root, "tools");
  writeFileSync(
    join(tools, "env"),
    `#!/bin/sh\nexec /usr/bin/env -i HOME=${home} PATH=${programs} /usr/bin/env "$@"\n`,
  );
  chmodSync(join(tools, "env"), 0o755);
  writeFileSync(shell, `#!/bin/sh\nPATH=${tools} exec /bin/sh -c "$3"\n`);
  chmodSync(shell, 0o755);
  return {
    home,
    programs,
    base,
    config: join(home, ".codex", "config.toml"),
    env: { PATH: `${programs}:/usr/bin:/bin`, HOME: home, SHELL: shell },
  };
}

function signalSource() {
  const listeners = new Set<(signal: NodeJS.Signals) => void>();
  const source: SignalSource = {
    on: (_signal, listener) => listeners.add(listener),
    off: (_signal, listener) => listeners.delete(listener),
  };
  return {
    source,
    emit: (signal: NodeJS.Signals) => [...listeners].forEach((one) => one(signal)),
    listeners,
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code !== "ESRCH") throw caught;
    return false;
  }
}

async function noProcessesLeft(home: string): Promise<void> {
  const file = join(home, "pids");
  if (!existsSync(file)) return;
  const pids = readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
  await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 30_000 });
}

const timing = { turnMs: 120_000, stopMs: 20_000 };

describe("the stop of turn 3", () => {
  const limits = { turnMs: 5000, stopMs: 100 };

  function client(answerStop: () => Promise<void>) {
    const view = new CheckView();
    let seq = 0;
    const setState = (state: SessionState) =>
      view.applyEntities([
        {
          kind: "session",
          id: "s1",
          seq: ++seq,
          data: { state } as Extract<Entity, { kind: "session" }>["data"],
        },
      ]);
    const call = async (method: string, params: Record<string, unknown>) => {
      switch (method) {
        case "directory.subscribe":
          return { entities: [] };
        case "projects.add":
          return { project: { id: "p1" } };
        case "projects.setTrust":
          return {};
        case "sessions.start":
          setState("idle");
          return { session: { id: "s1" } };
        case "agents.list":
          return { agents: [] };
        case "timeline.subscribe":
        case "timeline.fetch":
          return { items: [], older: false };
        case "sessions.send":
          setState("working");
          if (params.text === prompts.list) view.applyItems([agent("1")]);
          else setState("done");
          return {};
        case "sessions.stop":
          view.applyItems([item({ kind: "turn-end", outcome: "stopped" })]);
          setState("stopped");
          await answerStop();
          return {};
        default:
          throw new Error(`unexpected ${method}`);
      }
    };
    return { client: { call } as unknown as Pick<ClientConnection, "call">, view };
  }

  async function stopResult(answerStop: () => Promise<void>) {
    const fake = client(answerStop);
    const { results } = await runCodexChecks(fake.client, fake.view, "/p", { timing: limits });
    return results.find((result) => result.name === "turn 3: stop");
  }

  test("passes when the stop is answered at once", async () => {
    expect(await stopResult(async () => {})).toMatchObject({ passed: true });
  });

  test("fails when the answer to the stop itself comes past the limit", async () => {
    vi.useFakeTimers();
    try {
      const result = stopResult(() => new Promise((resolve) => setTimeout(resolve, 400)));
      await vi.runAllTimersAsync();
      expect(await result).toMatchObject({
        passed: false,
        reason: "timed out after 0.1 seconds waiting for the answer to the stop",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a whole run against a scripted codex", () => {
  test("passes all five turns, prints the report, leaves the configuration file alone and removes its folders", async () => {
    const run = setup();
    mkdirSync(join(run.home, ".codex"));
    writeFileSync(run.config, "model = 'x'\n");
    writeFileSync(join(run.home, ".gitconfig"), "[init]\n\tdefaultBranch = planted\n");
    const lines: string[] = [];
    const code = await runCodexCheck({
      env: run.env,
      root: run.base,
      out: (text) => lines.push(text),
      timing,
      probeMs: 30_000,
    });
    const text = lines.join("\n");
    expect(lines.filter((one) => one.startsWith("  FAIL"))).toEqual([]);
    expect(code).toBe(0);
    expect(lines.filter((one) => one.startsWith("  pass")).map((one) => one.split(":")[0])).toEqual(
      [
        "  pass  probe",
        "  pass  turn 1",
        "  pass  turn 1",
        "  pass  turn 2",
        "  pass  turn 3",
        "  pass  turn 4",
        "  pass  the server stops on SIGTERM",
        "  pass  turn 5",
        "  pass  the server stops on SIGTERM after the restart",
        "  pass  Codex's configuration file is unchanged",
      ],
    );
    expect(lines).toContain("Codex version: 0.177.1");
    expect(text).toContain('begins with "no rollout found for thread id": yes');
    expect(text).toContain("-32600");
    expect(text).toContain("approval policy never, sandbox dangerFullAccess");
    expect(text).toContain("thread/start for thread");
    expect(text).toContain("thread/resume for thread");
    expect(text).toContain("  thread/tokenUsage/updated:");
    expect(text).toContain("  userMessage:");
    expect(text).toContain("an invalid subagent activity from Codex: 1");
    expect.soft(text).not.toContain("  turn/started:");
    expect(text).toContain("a command that breaks the rules for a command: 2");
    expect(text).not.toContain("an item from Codex that does not match its schema");
    const threads = Object.keys(
      (JSON.parse(readFileSync(join(run.home, "fake-state.json"), "utf8")) as { threads: object })
        .threads,
    );
    expect(threads).toHaveLength(1);
    const listed = lines.slice(lines.indexOf("Threads left in Codex's history:") + 1, -1);
    expect(listed).toEqual([`  ${threads[0]}`]);
    expect(readFileSync(run.config, "utf8")).toBe("model = 'x'\n");
    expect(readdirSync(run.base)).toEqual([]);
    const starts = readFileSync(join(run.home, "starts"), "utf8").split("\n").filter(Boolean);
    expect(starts.map((entry) => (JSON.parse(entry) as { args: string[] }).args)).toEqual(
      Array(starts.length).fill(["app-server", "--listen", "stdio://"]),
    );
    expect(starts).toHaveLength(4);
    const heads = starts.map((entry) => (JSON.parse(entry) as { head: string | null }).head);
    expect(heads.filter((head) => head !== null)).toHaveLength(3);
    expect(heads.join("")).not.toContain("planted");
    await noProcessesLeft(run.home);
  }, 300_000);

  test("fails and says so at the top when Codex changes the configuration file, and leaves the change as it is", async () => {
    const run = setup();
    writeFileSync(join(run.home, "mutate-config"), "");
    const lines: string[] = [];
    const code = await runCodexCheck({
      env: run.env,
      root: run.base,
      out: (text) => lines.push(text),
      timing,
    });
    expect(code).toBe(1);
    const first = lines.find((one) => !one.startsWith("Running "));
    expect(first).toMatch(/^FAIL: Codex's configuration file .*config\.toml CHANGED/);
    expect(lines.filter((one) => one.startsWith("  FAIL")).map((one) => one.split(":")[0])).toEqual(
      ["  FAIL  Codex's configuration file is unchanged"],
    );
    expect(readdirSync(run.base)).toEqual([]);
    await noProcessesLeft(run.home);
  }, 300_000);

  test("stops a turn that hangs, fails its check, and goes on with the others", async () => {
    const run = setup();
    writeFileSync(join(run.home, "hang-reply"), "");
    const lines: string[] = [];
    const code = await runCodexCheck({
      env: run.env,
      root: run.base,
      out: (text) => lines.push(text),
      timing: { turnMs: 4_000, stopMs: 20_000 },
    });
    expect(code).toBe(1);
    expect(lines.filter((one) => one.startsWith("  FAIL")).map((one) => one.split(":")[0])).toEqual(
      ["  FAIL  turn 1"],
    );
    expect(lines.filter((one) => one.startsWith("  pass  turn"))).toHaveLength(5);
    await noProcessesLeft(run.home);
  }, 300_000);

  test("on SIGTERM ends the server and removes its folders, and gives 143", async () => {
    const run = setup();
    const { source, emit, listeners } = signalSource();
    const lines: string[] = [];
    const code = await runCodexCheck({
      env: run.env,
      root: run.base,
      signals: source,
      timing,
      out: (text) => {
        lines.push(text);
        if (text === "Running turn 3: stop") emit("SIGTERM");
      },
    });
    expect(code).toBe(143);
    expect(readdirSync(run.base)).toEqual([]);
    expect(listeners.size).toBe(0);
    await noProcessesLeft(run.home);
  }, 300_000);

  test("when the check cannot run says so, and removes its folders", async () => {
    const run = setup();
    const lines: string[] = [];
    const code = await runCodexCheck({
      env: { ...run.env, PATH: join(root, "empty") },
      root: run.base,
      out: (text) => lines.push(text),
      timing,
    });
    expect(code).toBe(1);
    expect(lines.some((one) => one.startsWith("The check could not run:"))).toBe(true);
    expect(readdirSync(run.base)).toEqual([]);
  }, 300_000);
});

describe("the conversation selection", () => {
  const wire = (message: Record<string, unknown>, fromAdapter = false): CodexLogEntry => ({
    message,
    fromAdapter,
    session: "s",
  });
  const scope = { threadId: "a", turnId: "t" };
  test("checks the model, level and single turn on the wire", () => {
    const model = {
      id: "gpt-5.4-nano",
      default: true,
      name: "gpt-5.4-nano",
      description: null,
      defaultThinkingLevel: null,
      thinkingLevels: [{ id: "low", name: "Low" }],
    };
    const [first, second] = selectModels([{ ...model, id: "gpt-5.4-mini" }, model]);
    const both = {
      ...model,
      thinkingLevels: [...model.thinkingLevels, { id: "high", name: "High" }],
    };
    expect(selectModels([both, { ...both, id: "gpt-5.4-mini" }])[1].thinkingLevel).toBe("high");
    expect(first.model).toBe("gpt-5.4-nano");
    expect(selectModels([{ ...model, id: "fake-mini" }, model])[0]).toEqual(first);
    expect(
      selectModels([{ ...model, id: "fake-mini" }, model], "fake-mini").map((s) => s.model),
    ).toEqual(["fake-mini", "fake-mini"]);
    expect(second.model).toBe("gpt-5.4-mini");
    expect(() => selectModels([])).toThrow();
    const log = [
      wire(
        { id: 1, method: "turn/start", params: { ...scope, model: "gpt-5.4-nano", effort: "low" } },
        true,
      ),
      wire({ id: 1, result: { turn: { id: "t" } } }),
    ];
    expect(judgeStart(log, first)).toEqual({ thread: "a", turn: "t" });
    expect(() => judgeStart(log, second)).toThrow();
    expect(() => judgeStart(log, { ...first, thinkingLevel: "high" })).toThrow();
    expect(() => judgeStart([...log, ...log], first)).toThrow();
  });
  test("matches the steer receipt and the final meter to the turn", () => {
    const log = [
      wire({ id: 1, method: "turn/steer", params: { clientUserMessageId: "key" } }, true),
      wire({ id: 1, result: { turnId: "t" } }),
      wire({
        method: "item/started",
        params: { ...scope, item: { type: "userMessage", clientId: "key" } },
      }),
      wire({
        method: "thread/tokenUsage/updated",
        params: { ...scope, tokenUsage: { last: { totalTokens: 30 }, modelContextWindow: 60 } },
      }),
    ];
    expect(judgeReceipt(log, "a", "t", true)).toBe("item/started");
    expect(() => judgeReceipt(log, "b", "t", true)).toThrow();
    expect(() => judgeReceipt(log, "a", "t", false)).toThrow();
    expect(judgeMeter(log, "a", "t", { used: 30, limit: 60 })).toContain("30/60");
    expect(() => judgeMeter(log, "a", "t", null)).toThrow();
  });
  test("requires the steer between commands, the marker and files, and no replay", () => {
    const list = [
      user("start"),
      command(0),
      user("extra"),
      command(0),
      item({
        kind: "agent",
        model: "mini",
        author: "Codex",
        streaming: false,
        text: "red marker word",
      }),
    ];
    judgeSteer(list, "extra");
    expect(() => judgeSteer(list.slice(0, 3), "extra")).toThrow();
    judgeReply(list, "done", ["marker", "red", "word"], "absent", "mini");
    const final = item({
      kind: "agent",
      model: "mini",
      author: "Codex",
      streaming: false,
      text: "done",
    });
    judgeReply([...list, final], "done", ["marker"], "absent", "mini");
    expect(() => judgeReply(list, "done", ["mark"], "absent", "mini")).toThrow();
    expect(() => judgeReply(list, "done", ["missing"], "absent", "mini")).toThrow();
    expect(() => judgeReply(list, "done", [], "marker", "mini")).toThrow();
    expect(() => judgeReply(list, "done", [], "absent", "wrong")).toThrow();
  });
  test("requires one untaken follow-up and one completed manual item", () => {
    const entry = { id: "q", text: "extra", kind: "follow-up", at: 0 };
    const end = item({ kind: "turn-end", outcome: "stopped" });
    expect(judgeStop([end], "stopped", [entry], "extra")).toBe("q");
    expect(() => judgeStop([end], "stopped", [], "extra")).toThrow();
    expect(() =>
      judgeStop([item({ kind: "turn-end", outcome: "failed" })], "stopped", [entry], "extra"),
    ).toThrow();
    expect(() => judgeStop([user("extra"), end], "stopped", [entry], "extra")).toThrow();
    const compact = item({
      kind: "compaction",
      trigger: "manual",
      status: "done",
      tokensBefore: 30,
      tokensAfter: 20,
    });
    expect(judgeCompact([compact], "done")).toEqual([30, 20]);
    expect(() => judgeCompact([compact, compact], "done")).toThrow();
    expect(() => judgeCompact([compact], "error")).toThrow();
  });
});

describe("the owner approvals selection", () => {
  test("bounds the configuration read without hashing a prefix", async () => {
    const path = join(root, "config.toml");
    writeFileSync(path, "a".repeat(1024 * 1024));
    expect(await hashConfig(path, true)).toBe(await hashConfig(path));
    writeFileSync(path, "a".repeat(1024 * 1024 + 1));
    expect(await hashConfig(path, true)).toContain("unchecked");
    expect(await hashConfig(root, true)).toContain("unreadable");
  });
  const path = "/project/test.txt";
  const subject: Extract<
    import("../packages/protocol/src/index.ts").ApprovalSubject,
    { kind: "edit" }
  > = {
    kind: "edit",
    changesOmitted: 0,
    changes: [
      {
        change: "added",
        path: "test.txt",
        binary: false,
        linesOmitted: 0,
        hunks: [{ oldStart: 0, newStart: 1, lines: [{ kind: "added", text: "checked" }] }],
      },
    ],
  } as const;
  const edit = (accepted: boolean) =>
    item({ kind: "tool", tool: subject, duration: null, status: accepted ? "done" : "declined" });
  const approval = (allows: boolean) => {
    const tool = edit(allows);
    if (tool.kind !== "tool" || tool.tool.kind !== "edit") throw new Error();
    const result = item({
      kind: "request",
      request: "r",
      details: {
        kind: "approval",
        title: "Edit files",
        subject: tool.tool,
        reason: null,
        choices: [
          { id: "allow-once", label: "Allow once", allows: true },
          { id: "deny", label: "Deny", allows: false },
        ],
      },
      outcome: "answered",
      choice: { label: allows ? "Allow once" : "Deny", allows },
    });
    if (result.kind !== "request") throw new Error();
    return result;
  };
  const colour = () => {
    const result = item({
      kind: "request",
      request: "q",
      details: {
        kind: "question",
        questions: [
          {
            text: "Pick",
            header: null,
            written: false,
            multiple: false,
            options: ["Red", "Blue"].map((label) => ({ label, description: null })),
          },
        ],
      },
      outcome: "answered",
      answers: [{ chosen: ["Red"], written: null }],
    });
    if (result.kind !== "request") throw new Error();
    return result;
  };
  const judge = (
    step: Parameters<typeof judgeApprovalStep>[0],
    items: TimelineItem[],
    exists: boolean,
    review?: unknown,
  ) => judgeApprovalStep(step, items, "done", "/project", path, exists, review);
  test("the owner must choose an offered response to the exact operation", () => {
    expect(expectedAnswer("allow", approval(true), "/project", path, "allow-once")).toEqual({
      kind: "approval",
      choice: "allow-once",
    });
    expect(expectedAnswer("allow", colour(), "/project", path, "red")).toEqual({
      kind: "question",
      answers: [{ chosen: ["Red"], written: null }],
    });
    expect(() => expectedAnswer("allow", colour(), "/project", path, "green")).toThrow();
    expect(() => expectedAnswer("deny", approval(false), "/project", path, "allow-once")).toThrow();
    expect(() =>
      expectedAnswer("allow", approval(true), "/project", "/other", "allow-once"),
    ).toThrow();
    expect(() => expectedAnswer("edit", approval(true), "/project", path, "allow-once")).toThrow();
  });
  test("requires matching choices, replies, statuses and marker effects", () => {
    const granted = [approval(true), edit(true), colour()];
    expect(judge("allow", [...granted, agent("Red")], true)).toContain("person");
    expect(() => judge("allow", [...granted, agent("Blue")], true)).toThrow();
    expect(() => judge("allow", [...granted, agent("Red")], false)).toThrow();
    expect(judge("deny", [approval(false), edit(false)], false)).toContain("declined");
    expect(() => judge("deny", [approval(false), edit(false)], true)).toThrow();
    expect(() => judge("deny", [edit(false)], false)).toThrow();
    expect(() => judge("deny", [approval(true), edit(true)], true)).toThrow();
    expect(judge("edit", [edit(true)], true)).toContain("workspace");
    expect(() => judge("edit", [approval(true), edit(true)], true)).toThrow();
    expect(judge("auto", [edit(true)], true, "approved")).toContain("Codex reviewer");
    expect(judge("auto", [approval(false), edit(false)], false)).toContain("person");
    expect(() => judge("auto", [edit(true)], true)).toThrow();
    expect(() => judge("auto", [edit(true)], true, "denied")).toThrow();
    const pwd = item({
      kind: "tool",
      tool: {
        kind: "command",
        command: "pwd",
        exitCode: 0,
        output: "/project\n",
        outputTruncated: false,
      },
      duration: null,
      status: "done",
    });
    expect(judge("command", [pwd], false)).toContain("completed");
    if (pwd.kind !== "tool" || pwd.tool.kind !== "command") throw new Error();
    const echo = { ...pwd, tool: { ...pwd.tool, command: "echo /project" } };
    expect(() => judge("command", [echo], false)).toThrow();
    expect(() => judge("command", [pwd, approval(true)], false)).toThrow();
    expect(() => judge("command", [command(0)], false)).toThrow();
    const refused = item({ kind: "turn-end", outcome: "failed", error: untrustedText });
    expect(judgeApprovalStep("untrusted", [refused], "error", "/project", path, false)).toContain(
      "refused",
    );
    expect(() =>
      judgeApprovalStep("untrusted", [failedTurn()], "error", "/project", path, false),
    ).toThrow();
  });
  test("only a matching automatic review of this turn's sibling file counts", () => {
    const access = {
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
      sandboxPolicy: {
        type: "workspaceWrite",
        networkAccess: false,
        writableRoots: [],
        excludeSlashTmp: true,
        excludeTmpdirEnvVar: true,
      },
    };
    const action = { type: "applyPatch", cwd: "/project", files: ["../outside.txt"] };
    const review = {
      threadId: "t",
      turnId: "current",
      decisionSource: "agent",
      action,
      review: { status: "approved" },
    };
    const entry = (fromAdapter: boolean, message: Record<string, unknown>) => ({
      session: "s",
      fromAdapter,
      message,
    });
    const checkReview = (change: Record<string, unknown>) =>
      judgeAccess(
        [
          entry(true, { id: 1, method: "thread/start" }),
          entry(false, {
            id: 1,
            result: { thread: { id: "t" }, ...access, sandbox: access.sandboxPolicy },
          }),
          entry(true, { id: 2, method: "turn/start", params: { threadId: "t", ...access } }),
          entry(false, { id: 2, result: { turn: { id: "current" } } }),
          entry(false, {
            method: "item/autoApprovalReview/completed",
            params: { ...review, ...change },
          }),
        ],
        "auto",
        "/project",
      ).review;
    expect(checkReview({})).toBe("approved");
    for (const wrong of [
      { turnId: "old" },
      { action: { type: "network" } },
      { action: { ...action, files: ["../elsewhere"] } },
      { action: { ...action, files: ["../outside.txt", "extra"] } },
      { action: { ...action, cwd: "/elsewhere/nested" } },
    ])
      expect(checkReview(wrong)).toBeUndefined();
  });
  test("requires effective settings, a matching thread and the turn overrides", () => {
    const settings = { approvalPolicy: "on-request", approvalsReviewer: "user" };
    const sandbox = { type: "readOnly", networkAccess: false };
    const sent = (message: Record<string, unknown>) => ({
      session: "s",
      fromAdapter: true,
      message,
    });
    const received = (message: Record<string, unknown>) => ({
      session: "s",
      fromAdapter: false,
      message,
    });
    const entries = [
      sent({ method: "thread/start", id: 1 }),
      received({
        id: 1,
        result: { thread: { id: "t" }, ...settings, sandbox, instructionSources: ["/p/AGENTS.md"] },
      }),
    ];
    const turn = sent({
      method: "turn/start",
      params: { threadId: "t", ...settings, sandboxPolicy: sandbox },
    });
    expect(judgeAccess([...entries, turn], "ask", "/p")).toMatchObject({ source: true });
    expect(judgeAccess([...entries, turn], "ask", "/elsewhere").source).toBe(false);
    expect(() => judgeAccess(entries, "ask", "/p")).toThrow();
    expect(() => judgeAccess([...entries, turn], "auto", "/p")).toThrow();
    const next = {
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "dangerFullAccess" },
    };
    const update = (threadId: string) =>
      received({ method: "thread/settings/updated", params: { threadId, threadSettings: next } });
    const full = sent({ method: "turn/start", params: { threadId: "t", ...next } });
    expect(() => judgeAccess([...entries, update("wrong"), full], "full-access", "/p")).toThrow();
    expect(judgeAccess([...entries, update("t"), full], "full-access", "/p")).toMatchObject({
      source: true,
    });
    const method = "item/tool/requestUserInput";
    const tally = tallyCodexDropped([
      received({ id: 1, method }),
      received({ id: "1", method }),
      sent({ id: "1", error: {} }),
      sent({ id: 1, result: {} }),
    ]);
    expect([...tally.handled]).toEqual([[method, 1]]);
    expect([...tally.requests]).toEqual([[method, 1]]);
  });
});

describe("the tools check", () => {
  test.each(["search", "direct", "no-secret", "miss", "missing-resume"])(
    "checks discovery, resume and secret independently with the %s stand-in",
    async (mode) => {
      vi.stubEnv("CHECK_MODEL", mode === "direct" ? "small" : undefined);
      try {
        const run = setup();
        const script = fileURLToPath(
          new URL("../apps/server/src/codex-stand-in.ts", import.meta.url),
        );
        writeFileSync(
          join(run.programs, "codex"),
          `#!/bin/sh\nexport STAND_IN_TOOLS=${mode}\nexec "${process.execPath}" "${script}" 0.177.1 0 -- "$@"\n`,
        );
        const lines: string[] = [];
        const value = randomBytes(12).toString("hex") + "🐋";
        const code = await runCodexCheck({
          tools: true,
          env: run.env,
          root: run.base,
          timing,
          out: (line) => {
            lines.push(line);
            if (mode === "missing-resume" && line === "Pass server restart.") {
              const [folder] = readdirSync(run.base);
              writeFileSync(join(run.base, folder!, "data", "logs", "agents.log"), "");
            }
          },
          ask: async () => value,
        });
        const report = lines.join("\n");
        expect(report.includes(value)).toBe(false);
        expect(report).not.toMatch(/probe|Call Whaleshark|Bearer|stand-in-secret|approval policy/u);
        expect(report).toContain("Pass show_message");
        if (mode === "missing-resume") {
          expect(report).toContain(
            "FAIL resume after restart, no matching thread/resume request and reply",
          );
          expect(report).not.toContain("Unverified resume");
        } else expect(report).toContain("Pass resume after restart");
        expect(report).toContain("Pass one-minute hold and release");
        expect(report).toContain("Unverified title isolation");
        expect(report).toContain("Unverified coexistence");
        if (mode === "direct") expect(lines[0]).toBe("Model: small");
        expect(report).toContain(
          mode === "miss" ? "FAIL discovery, session_list did not complete" : "Pass discovery",
        );
        if (mode === "no-secret") {
          expect(report).toContain(
            "FAIL secret request and reply length, no secret request was received",
          );
          expect(report).toContain("Unverified reply length and storage");
          expect(report).not.toContain("Unverified resume");
        } else {
          expect(report).toContain("Pass secret request and reply length");
          expect(report).toContain("Pass dummy value in storage and logs");
        }
        expect(lines.every((line) => line.length <= 2000)).toBe(true);
        expect(code).toBe(["miss", "no-secret", "missing-resume"].includes(mode) ? 1 : 0);
        const dir = join(run.home, ".codex-stand-in", "threads");
        expect(readdirSync(dir)).toHaveLength(1);
        expect(JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]!), "utf8"))).toEqual({
          turns: 5,
        });
        expect(readdirSync(run.base)).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    },
    30000,
  );

  test("server output and storage are checked across chunk boundaries", async () => {
    const value = randomBytes(9).toString("hex") + "🐋";
    const log = new CodexToolsLog();
    log.dummy = value;
    mkdirSync(join(root, "logs"));
    writeFileSync(join(root, "logs", "agents.log"), "");
    writeFileSync(join(root, "server.db"), "x".repeat(65534) + value);
    await expect(log.verify(root)).rejects.toThrow();
    writeFileSync(join(root, "server.db"), "");
    await log.verify(root);
    log.push(value.slice(0, 10));
    log.push(value.slice(10));
    await expect(log.verify(root)).rejects.toThrow();
  });
  test.each(["raw", "database", "output", "quoted"])(
    "checks quoted disposable values in %s",
    async (source) => {
      const value = randomBytes(9).toString("hex") + '"\\🐋';
      const log = new CodexToolsLog();
      log.dummy = value;
      const stored = source === "quoted" ? quote(value, Infinity) : JSON.stringify(value);
      mkdirSync(join(root, "logs"));
      writeFileSync(
        join(root, "logs", "agents.log"),
        source === "raw" || source === "quoted" ? stored : "",
      );
      writeFileSync(
        join(root, "server.db"),
        source === "database" ? "x".repeat(65534) + stored : "",
      );
      if (source === "output") {
        log.push(stored.slice(0, 12));
        log.push(stored.slice(12));
      }
      await expect(log.verify(root)).rejects.toThrow();
    },
  );
  test("a matching resume request without the matching reply is insufficient", () => {
    const entries = [
      { session: "s", fromAdapter: true, message: { id: 1, method: "thread/start", params: {} } },
      { session: "s", fromAdapter: false, message: { id: 1, result: { thread: { id: "x" } } } },
      {
        session: "s",
        fromAdapter: true,
        message: { id: 2, method: "thread/resume", params: { threadId: "x" } },
      },
      { session: "s", fromAdapter: false, message: { id: 2, result: { thread: { id: "y" } } } },
    ];
    expect(() => checkResume(entries, "s")).toThrow();
    expect(() =>
      checkResume(
        [
          ...entries,
          {
            session: "other",
            fromAdapter: false,
            message: { id: 2, result: { thread: { id: "x" } } },
          },
        ],
        "s",
      ),
    ).toThrow();
  });
  test("only the exact length after asking for the secret counts", () => {
    const tool = (name: string) =>
      item({
        kind: "tool",
        status: "done",
        duration: null,
        tool: {
          kind: "other",
          name: "whaleshark." + name,
          input: null,
          output: null,
          summary: null,
          outputTruncated: false,
        },
      });
    const calls = [tool("find_tools"), tool("ask_for_secret")];
    checkSecretReply([...calls, agent("4")], "abc🐋");
    checkSecretReply([tool("ask_for_secret"), agent("4")], "abc🐋");
    for (const items of [[agent("4")], [...calls, agent("5")], [...calls, agent("4 letters")]])
      expect(() => checkSecretReply(items, "abc🐋")).toThrow();
  });
});

describe("the usage check", () => {
  test("private output is one line capped exactly at 2,000 characters", () => {
    expect(privateCheckLine("a".repeat(2000))).toBe("a".repeat(2000));
    expect(privateCheckLine("a\n" + "b".repeat(1999))).toBe("a " + "b".repeat(1997) + "…");
  });

  test.each(["ready", "signed-out", "fail"] as const)(
    "one private reading, at most one turn and no resets when %s",
    async (state) => {
      const run = setup();
      const program = codexStandIn(codexStandInVersion, state === "signed-out" ? state : undefined);
      writeFileSync(
        join(run.programs, "codex"),
        `#!/bin/sh\nexec "${program.command}" ${program.args.map((a) => JSON.stringify(a)).join(" ")} "$@"\n`,
      );
      const dir = join(run.home, ".codex-stand-in");
      mkdirSync(dir);
      if (state === "fail") writeFileSync(join(dir, "account"), "fail");
      mkdirSync(join(run.home, ".codex"));
      writeFileSync(run.config, "x".repeat(1024 * 1024 + 1));
      const lines: string[] = [];
      const result = await runCodexCheck({
        usage: true,
        proc: root,
        env: { ...run.env, CHECK_MODEL: "large" },
        root: run.base,
        timing,
        out: (line) => lines.push(line),
      });
      expect(lines.every((line) => line.length <= 2000)).toBe(true);
      const report = lines.join("\n");
      expect(report).not.toMatch(
        /Bearer|stand-in-secret|private account|codex-stand-in|Reply with|threadId|probe/u,
      );
      expect(report).toContain("Unverified configuration");
      expect(result, report).toBe(state === "ready" ? 0 : 1);
      if (state === "signed-out") {
        expect(report).toContain("Skipped limits");
        expect(existsSync(join(dir, "accounts"))).toBe(false);
      } else {
        const accounts = readFileSync(join(dir, "accounts"), "utf8").trim().split("\n");
        expect(accounts).toHaveLength(1);
        expect(accounts[0]).toContain("account/rateLimits/read");
        const threads = join(dir, "threads");
        expect(readdirSync(threads)).toHaveLength(1);
        expect(report).toContain("Pass session and model reports");
        if (state === "ready") {
          expect(report).toContain("Pass fresh plan window");
          expect(report).toContain("Pass session and model reports");
          expect(report).toContain("Skipped spending a reset");
          expect(JSON.parse(readFileSync(join(threads, readdirSync(threads)[0]!), "utf8"))).toEqual(
            { turns: 1 },
          );
        }
      }
      expect(readdirSync(run.base)).toEqual([]);
    },
    30000,
  );

  test("counts Codex processes without reading their arguments", async () => {
    for (const [id, name] of [
      ["1", "codex"],
      ["2", "codex-daemon"],
      ["3", "node"],
      ["self", "codex"],
      ["4", ""],
    ] as const) {
      mkdirSync(join(root, id));
      if (name) writeFileSync(join(root, id, "comm"), name + "\n");
    }
    expect(await codexProcesses(root)).toEqual(new Set(["1", "2"]));
  });

  test("requires the matching completed turn and whole totals in both reports", () => {
    const entry = (message: Record<string, unknown>, fromAdapter = false): CodexLogEntry => ({
      session: "s",
      fromAdapter,
      message,
    });
    const total = {
      inputTokens: 12,
      cachedInputTokens: 3,
      cacheWriteInputTokens: 2,
      outputTokens: 5,
      totalTokens: 17,
      reasoningOutputTokens: 3,
    };
    const scope = { threadId: "t", turnId: "a" };
    const sample = (params: object) =>
      entry({
        method: "thread/tokenUsage/updated",
        params: { ...scope, tokenUsage: { total, last: { totalTokens: 1 } }, ...params },
      });
    const log = [
      entry({ id: 1, method: "turn/start", params: { threadId: "t", model: "m" } }, true),
      entry({ method: "model/rerouted", params: { ...scope, toModel: "rerouted" } }),
      sample({}),
      entry({ id: 1, result: { turn: { id: "a" } } }),
      sample({ threadId: "child", tokenUsage: {} }),
      sample({ turnId: "other", tokenUsage: {} }),
      entry({
        method: "turn/completed",
        params: { threadId: "t", turn: { id: "a", status: "completed" } },
      }),
      sample({ tokenUsage: {} }),
    ];
    const figures = {
      input: 7,
      cacheRead: 3,
      cacheWrite: 2,
      output: 5,
      turns: 1,
      reportedCostMicros: 0,
      estimatedCostMicros: 0,
      priced: "unpriced" as const,
      unpricedTokens: 17,
      cacheHitRate: 0.3,
    };
    const sessions: Result<"usage.report"> = {
      totals: figures,
      rows: [{ ...figures, session: "s", title: "", agent: "codex" }],
      next: null,
      pricesAsOf: null,
      overridden: 0,
    };
    const models = { ...sessions, rows: [{ ...figures, model: "rerouted", agent: "codex" }] };
    expect(judgeUsage(log, "s", sessions, models)).toBe(true);
    const earlier = sample({
      tokenUsage: { total: { ...total, inputTokens: 22, totalTokens: 27 } },
    });
    const clock = new TestClock();
    const delayed = [...log.slice(0, 2), earlier];
    clock.setTimeout(() => delayed.push(...log.slice(2)), 1000);
    clock.advance(1000);
    expect.soft(judgeUsage(delayed, "s", sessions, models)).toBe(false);
    for (const invalid of [
      { estimatedCostMicros: 123456 },
      { priced: "reported" as const },
      { priced: "estimated" as const },
      { unpricedTokens: 16 },
      { cacheHitRate: 0 },
    ]) {
      const inconsistent = { ...figures, ...invalid };
      expect.soft(judgeUsage(log, "s", { ...sessions, totals: inconsistent }, models)).toBe(false);
      expect.soft(judgeUsage(log, "s", sessions, { ...models, totals: inconsistent })).toBe(false);
      expect
        .soft(
          judgeUsage(log, "s", sessions, {
            ...models,
            rows: [{ ...models.rows[0]!, ...inconsistent }],
          }),
        )
        .toBe(false);
    }

    const start = sample({
      tokenUsage: {
        total: {
          inputTokens: 4,
          outputTokens: 1,
          reasoningOutputTokens: 1,
          totalTokens: 5,
          cachedInputTokens: 0,
        },
      },
    });
    const multiple = [log[0]!, start, ...log.slice(1)];
    const first = {
      ...figures,
      input: 4,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      cacheHitRate: 0,
      priced: "estimated" as const,
      estimatedCostMicros: 7,
      unpricedTokens: 0,
      model: "m",
      agent: "codex",
    };
    const second = {
      ...figures,
      input: 3,
      output: 4,
      cacheHitRate: 0.5,
      unpricedTokens: 12,
      model: "rerouted",
      agent: "codex",
    };
    const combined = {
      ...figures,
      priced: "mixed" as const,
      estimatedCostMicros: 7,
      unpricedTokens: 12,
    };
    const bySession = {
      ...sessions,
      totals: combined,
      rows: [{ ...sessions.rows[0]!, ...combined }],
    };
    const byModel = { ...models, totals: combined, rows: [second, first] };
    expect.soft(judgeUsage(multiple, "s", bySession, byModel)).toBe(true);
    for (const wrong of [
      [
        { ...second, input: 4 },
        { ...first, input: 3 },
      ],
      [second, { ...first, estimatedCostMicros: 6 }],
      [second, { ...first, model: "rerouted" }],
      [second, { ...first, priced: "mixed" as const }],
      [second, { ...first, turns: 2 }],
    ])
      expect(judgeUsage(multiple, "s", bySession, { ...byModel, rows: wrong })).toBe(false);
    for (const broken of [
      log.slice(0, -2),
      log.slice(1),
      [...log, ...log],
      log.filter((e) => e !== log[2]),
      log.filter((e) => e !== log[3]),
    ])
      expect(judgeUsage(broken, "s", sessions, models)).toBe(false);
    for (const field of [
      "input",
      "cacheRead",
      "output",
      "cacheWrite",
      "turns",
      "reportedCostMicros",
    ]) {
      const totals = { ...figures, [field]: 1_000 };
      expect(judgeUsage(log, "s", { ...sessions, totals }, models)).toBe(false);
      expect(judgeUsage(log, "s", sessions, { ...models, totals })).toBe(false);
    }
    expect(
      judgeUsage(log, "s", sessions, { ...models, rows: [{ ...models.rows[0]!, model: "m" }] }),
    ).toBe(false);
    expect(judgeUsage(log, "s", { ...sessions, rows: [] }, models)).toBe(false);
  });
});

describe("the subagents check", () => {
  test("requires a later report on the same running item", () => {
    const first = item({
      kind: "subagent",
      status: "running",
      name: null,
      description: "",
      depth: 1,
      progress: null,
      duration: null,
      result: null,
      resultCut: false,
    });
    if (first.kind !== "subagent") throw new Error();
    const final = {
      ...first,
      status: "done" as const,
      rev: first.rev + 1,
      duration: 10,
      result: "ok",
    };
    expect(reportedChild(first, final)).toBe(true);
    expect(reportedChild(undefined, final)).toBe(false);
    expect(reportedChild(final, final)).toBe(false);
    for (const wrong of [
      undefined,
      first,
      { ...final, id: "other" },
      { ...final, seq: first.seq + 1 },
      { ...final, rev: first.rev },
      { ...final, status: "stopped" as const },
      { ...final, result: null },
      { ...final, result: " " },
    ])
      expect(reportedChild(first, wrong)).toBe(false);
  });
  test.each(["ready", "signed-out"] as const)(
    "runs only the supported step when %s",
    async (state) => {
      const run = setup();
      const program = codexStandIn(codexStandInVersion, state === "signed-out" ? state : undefined);
      writeFileSync(
        join(run.programs, "codex"),
        `#!/bin/sh\nexec "${program.command}" ${program.args.map((a) => JSON.stringify(a)).join(" ")} "$@"\n`,
      );
      mkdirSync(join(run.home, ".codex"));
      writeFileSync(run.config, "x".repeat(1024 * 1024 + 1));
      const dir = join(run.home, ".codex-stand-in");
      const lines: string[] = [];
      const code = await runCodexCheck({
        subagents: true,
        env: { ...run.env, CHECK_MODEL: "large" },
        root: run.base,
        timing,
        out: (line) => {
          lines.push(line);
          if (line === "Pass running subagent.") writeFileSync(join(dir, "release"), "");
        },
      });
      const report = lines.join("\n");
      expect(lines.every((l) => l.length <= 2000)).toBe(true);
      expect(report).not.toMatch(
        /private report|check-child|Spawn one|stand-in-secret|Bearer|threadId/u,
      );
      expect(report).toContain("Unsupported individual stop");
      expect(report).toContain("Unverified configuration");
      expect(code, report).toBe(state === "ready" ? 0 : 1);
      const threads = join(dir, "threads");
      if (state === "ready") {
        expect(report).toContain("Pass completed subagent report.");
        expect(readdirSync(threads)).toHaveLength(1);
        expect(JSON.parse(readFileSync(join(threads, readdirSync(threads)[0]!), "utf8"))).toEqual({
          turns: 1,
        });
      } else {
        expect(report).toContain("Unverified subagent report");
        expect(existsSync(threads) ? readdirSync(threads) : []).toEqual([]);
      }
      expect(readdirSync(run.base)).toEqual([]);
    },
    30000,
  );
});

test.each(["missing", undefined])(
  "model selection stops before spending a turn for %s",
  async (chosen) => {
    const run = setup();
    const program = codexStandIn(codexStandInVersion);
    writeFileSync(
      join(run.programs, "codex"),
      `#!/bin/sh\nexec "${program.command}" ${program.args.map((a) => JSON.stringify(a)).join(" ")} "$@"\n`,
    );
    const lines: string[] = [];
    expect(
      await runCodexCheck({
        conversation: true,
        env: { ...run.env, CHECK_MODEL: chosen },
        root: run.base,
        timing,
        out: (l) => lines.push(l),
      }),
    ).toBe(1);
    expect(lines.join("\n")).toContain(chosen ? "not a listed Codex model" : "no priced model");
    const threads = join(run.home, ".codex-stand-in", "threads");
    expect(existsSync(threads) ? readdirSync(threads) : []).toEqual([]);
  },
  30000,
);

test.each([true, false])(
  "an answered approval without a question leaves later steps independent when the marker matches: %s",
  async (matches) => {
    const run = setup();
    const program = codexStandIn(codexStandInVersion);
    writeFileSync(
      join(run.programs, "codex"),
      `#!/bin/sh\nexec "${program.command}" ${program.args.map((a) => JSON.stringify(a)).join(" ")} "$@"\n`,
    );
    const lines: string[] = [];
    const folder = join(run.home, ".codex-stand-in");
    mkdirSync(folder);
    const models = join(folder, "check-models");
    writeFileSync(models, "");
    if (!matches) writeFileSync(join(folder, "start"), "missing-marker");
    const answers = ["allow-once", "deny", "deny"];
    const code = await runCodexCheck({
      approvals: true,
      env: { ...run.env, CHECK_MODEL: "large" },
      root: run.base,
      timing,
      out: (l) => lines.push(l),
      ask: async () => answers.shift() ?? "",
    });
    const report = lines.join("\n");
    expect(report).toContain("Model large");
    expect(readFileSync(models, "utf8").trim().split("\n")).toEqual(["large", "large"]);
    expect(report).toContain("skipped: one model chosen");
    expect(report).toContain("unverified: the model did not use the question tool");
    expect(report).toContain(matches ? "Pass allow" : "FAIL allow");
    for (const step of ["deny", "edit", "command", "untrusted", "auto"])
      expect(report).toContain("Pass " + step);
    expect(code, report).toBe(matches ? 0 : 1);
  },
  60000,
);

test("a failed command still runs stop, resume and compaction without printing replies", async () => {
  const run = setup();
  const program = codexStandIn(codexStandInVersion);
  writeFileSync(
    join(run.programs, "codex"),
    `#!/bin/sh\nexec "${program.command}" ${program.args.map((a) => JSON.stringify(a)).join(" ")} "$@"\n`,
  );
  const lines: string[] = [];
  const result = await runCodexCheck({
    conversation: true,
    env: { ...run.env, CHECK_MODEL: "large" },
    root: run.base,
    timing,
    out: (l) => lines.push(l),
  });
  const report = lines.join("\n");
  expect(result).toBe(1);
  expect(report).toContain("FAIL commands and switch");
  expect(report).toContain("2. Stop with a pending steer");
  expect(report).toContain("3. Resume with attachments and a mention");
  expect(report).toContain("Pass, manual compaction");
  expect(report).not.toContain("private reply text");
}, 60000);
