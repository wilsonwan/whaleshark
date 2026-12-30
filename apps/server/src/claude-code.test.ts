import { plainText } from "./clean-text.ts";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import * as sdk from "@anthropic-ai/claude-agent-sdk";
import { maxSessionQueue, type Answer, type PermissionMode } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type {
  AdapterEvent,
  AdapterOpenOptions,
  AdapterSession,
  AdapterTools,
  AgentAdapter,
} from "./adapter.ts";
import * as versions from "./agent-versions.ts";
import {
  claudeCodeAdapter,
  installedClaudeCode,
  interruptOptions,
  firstLineMs,
  modelNotRestoredText,
  notInstalledText,
  readSignedIn,
  unreadableAttachmentText,
  silentText,
} from "./claude-code.ts";
import { maxOpenMessages } from "./claude-code-mapping.ts";
import * as itemSize from "./item-size.ts";
import { ClaudeCodeOutput } from "./claude-code-output.ts";
import { ClaudeResets } from "./claude-code-resets.ts";
import { StreamBatch } from "./stream-batch.ts";
import {
  autoCompactText,
  compactErrorText,
  failingCompactCommand,
  contextTokensAfterCompaction,
  contextTokensBeforeCompaction,
  contextWindow,
  localOutputText,
  modeErrorText,
  refusedModelText,
  startupError,
  steerClosingText,
  steerLateText,
  steerReply,
} from "./claude-code-stand-in-scripts.ts";
import { entryText, maxEntryTextBytes } from "./raw-log.ts";
import { TestClock } from "./test-sessions.ts";
import { standIn, standInVersion, type StandInFlag } from "./test-setups.ts";
import { catalogueOf } from "./tools/find-tools.ts";
import { firstTools } from "./tools/first-tools.ts";

vi.mock(import("@anthropic-ai/claude-agent-sdk"), async (load) => ({ ...(await load()) }));
vi.setConfig({ testTimeout: 60_000 });

let root: string;
let onPath: string;
let home: string;
let native: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-claude-"));
  onPath = join(root, "bin");
  home = join(root, "home");
  native = join(home, ".local", "bin");
  mkdirSync(onPath);
  mkdirSync(native, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function install(folder: string): string {
  const path = join(folder, "claude");
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
}

test("Claude Code is found on the PATH first, then in ~/.local/bin, and otherwise not at all", () => {
  expect(installedClaudeCode({ PATH: onPath, HOME: home })).toBeUndefined();
  const local = install(native);
  expect(installedClaudeCode({ PATH: onPath, HOME: home })).toEqual({ command: local, args: [] });
  expect(installedClaudeCode({ HOME: home })).toEqual({ command: local, args: [] });
  const path = install(onPath);
  expect(installedClaudeCode({ PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
});

describe("the modes offered", () => {
  test("the adapter offers the four modes in ladder order, each enforced by the agent", () => {
    expect(claudeCodeAdapter({ locate: () => undefined }).permissionModes).toEqual([
      { mode: "ask", enforcedBy: "agent" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "auto", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ]);
  });
});

interface Opened {
  session: AdapterSession;
  events: AdapterEvent[];
  logs: string[];
  drops: string[];
  raw: string[];
  onRaw?: (entry: string) => void;
}

interface OpenChoices {
  reference?: string;
  env?: Record<string, string>;
  imported?: boolean;
  usageSoFar?: AdapterOpenOptions["usageSoFar"];
  copyOf?: AdapterOpenOptions["copyOf"];
  tools?: AdapterTools;
  model?: string | null;
  thinkingLevel?: string | null;
  ultracode?: boolean;
  fast?: boolean;
  flags?: StandInFlag[];
  adapter?: AgentAdapter;
}

const opened: AdapterSession[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((session) => session.close()));
});

async function openSession(
  mode: PermissionMode,
  trusted = true,
  choices: OpenChoices = {},
): Promise<Opened> {
  const project = join(root, "project");
  mkdirSync(project, { recursive: true });
  const events: AdapterEvent[] = [];
  const logs: string[] = [];
  const drops: string[] = [];
  const raw: string[] = [];
  const run = { events, logs, drops, raw } as unknown as Opened;
  const adapter =
    choices.adapter ??
    claudeCodeAdapter({ locate: () => standIn(standInVersion, ...(choices.flags ?? [])) });
  const session = await adapter.open({
    clean: plainText,
    imported: choices.imported,
    usageSoFar: choices.usageSoFar,
    ...(choices.copyOf && { copyOf: choices.copyOf }),
    sessionId: "s1",
    folder: project,
    mode,
    ...(choices.tools && { tools: choices.tools }),
    model: choices.model ?? null,
    thinkingLevel: choices.thinkingLevel ?? null,
    ultracode: choices.ultracode,
    fast: choices.fast,
    trusted,
    reference: choices.reference,
    report: (event) => events.push(event),
    drop: (reason) => drops.push(reason),
    rawLog: (text) => {
      raw.push(text);
      run.onRaw?.(text);
    },
    log: (line) => logs.push(line),
    env: { PATH: process.env.PATH ?? "", HOME: home, ...choices.env },
    processes: { add: () => {}, remove: () => {} },
  });
  opened.push(session);
  run.session = session;
  return run;
}

const wait = { timeout: 20_000 };

async function ended(run: Opened, since = 0): Promise<AdapterEvent> {
  let found: AdapterEvent | undefined;
  await vi.waitFor(() => {
    found = run.events.slice(since).find((event) => event.type === "turn-ended");
    expect(found).toBeDefined();
  }, wait);
  return found as AdapterEvent;
}

async function turn(run: Opened, text: string): Promise<AdapterEvent> {
  const since = run.events.length;
  await run.session.startTurn(text, []);
  return ended(run, since);
}

function texts(events: readonly AdapterEvent[]): string[] {
  const byKey = new Map<string, string>();
  for (const event of events) {
    if (
      (event.type === "item-added" || event.type === "item-changed") &&
      event.content.kind === "agent"
    ) {
      byKey.set(event.key, String(event.content.text));
    }
  }
  return [...byKey.values()];
}

function tools(events: readonly AdapterEvent[]): Map<string, { status: unknown; tool: unknown }> {
  const byKey = new Map<string, { status: unknown; tool: unknown }>();
  for (const event of events) {
    if (
      (event.type === "item-added" || event.type === "item-changed") &&
      event.content.kind === "tool"
    ) {
      byKey.set(event.key, { status: event.content.status, tool: event.content.tool });
    }
  }
  return byKey;
}

async function request(
  run: Opened,
  count = 1,
): Promise<Extract<AdapterEvent, { type: "request" }>[]> {
  await vi.waitFor(
    () => expect(run.events.filter((event) => event.type === "request")).toHaveLength(count),
    wait,
  );
  return run.events.filter((event) => event.type === "request");
}

test("a rejection inside the event interval and an assistant limit error apply only to their failed turns", async () => {
  const run = await openSession("ask");
  expect(await turn(run, "limit-stop")).toMatchObject({
    outcome: "failed",
    limit: { resetsAt: 1800000010000 },
  });
  expect(run.events.filter((event) => event.type === "limits")).toMatchObject([
    { limits: { windows: [{ id: "five-hour", resetsAt: 1800000000000, percentUsed: null }] } },
  ]);
  expect(await turn(run, "fail")).not.toHaveProperty("limit");
  expect(await turn(run, "limit-assistant")).toMatchObject({
    outcome: "failed",
    limit: { resetsAt: null },
  });
});

test("closing before the SDK spawns a process ends the query and reports one exit", async () => {
  const stream = new PassThrough({ objectMode: true });
  const close = vi.fn(() => stream.end());
  const version = vi
    .spyOn(versions, "readProgramVersion")
    .mockResolvedValue(versions.minimumVersions.claudecode);
  const query = vi.spyOn(sdk, "query").mockReturnValue({
    [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator](),
    close,
  } as unknown as sdk.Query);
  try {
    const run = await openSession("auto");
    const closing = Promise.all([run.session.close(), run.session.close()]);
    await setImmediate();
    expect(close).toHaveBeenCalledOnce();
    await closing;
    expect(ofType(run, "exited")).toEqual([{ type: "exited", code: null, signal: null }]);
  } finally {
    stream.end();
    query.mockRestore();
    version.mockRestore();
  }
});

test.each(["starts", "refuses", "fails"])("startup waits until Claude Code %s", async (how) => {
  const stream = new PassThrough({ objectMode: true });
  const version = vi
    .spyOn(versions, "readProgramVersion")
    .mockResolvedValue(versions.minimumVersions.claudecode);
  const query = vi.spyOn(sdk, "query").mockReturnValue({
    [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator](),
    supportedCommands: async () => [],
    getContextUsage: async () => ({ totalTokens: 1, rawMaxTokens: 100 }),
    interrupt: async () => {},
    close: () => stream.end(),
  } as unknown as sdk.Query);
  try {
    const run = await openSession("auto");
    const started = vi.fn();
    await run.session.startTurn("Count the apples", []);
    run.session.whenTurnStarts!(started);
    expect(started).not.toHaveBeenCalled();
    if (how === "fails") stream.destroy(new Error("Could not initialize"));
    else
      stream.write({
        type: "system",
        subtype: "init",
        claude_code_version: standInVersion,
        permissionMode: how === "starts" ? "auto" : "default",
      });
    await setImmediate();
    if (how === "starts") {
      expect(started).toHaveBeenCalledOnce();
      const late = vi.fn();
      run.session.whenTurnStarts!(late);
      expect(late).toHaveBeenCalledOnce();
    } else {
      expect(ofType(run, "turn-ended")).toMatchObject([
        {
          outcome: "failed",
          error: expect.stringContaining(how === "refuses" ? "mode" : "Could not initialize"),
        },
      ]);
      expect(started).not.toHaveBeenCalled();
    }
  } finally {
    query.mockRestore();
    version.mockRestore();
  }
});

describe("a session in each mode", () => {
  test.each([["full-access", "bypassPermissions"]] as const)(
    "%s starts Claude Code in %s, with the host answering prompts",
    async (mode, started) => {
      const run = await openSession(mode);
      expect(await turn(run, "mode")).toEqual({ type: "turn-ended", outcome: "done" });
      const [text = ""] = texts(run.events);
      expect(text).toBe(
        [
          `started: ${started}`,
          "sources: user, project, local",
          "options: allowDangerouslySkipPermissions=true permissionPrompts=host permissionPromptTool=stdio askWhenAutoModeCannotCheck=true",
          `now: ${started}`,
          "resumed: none",
        ].join("\n"),
      );
      expect(run.logs).toContainEqual(
        expect.stringMatching(
          new RegExp(
            `^Starting Claude Code ${standInVersion} at \\S+ for session s1 in the mode ${mode}, with the setting sources user, project, local$`,
          ),
        ),
      );
      expect(run.drops).toEqual([]);
    },
  );
});

describe("prompts", () => {
  test("a prompt becomes a request keyed by its tool call, and denying it declines the tool, with Claude Code's text as its output", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("ask", []);
    const [first] = await request(run);
    expect(first?.key).toMatch(/^toolu_/);
    expect(first?.details).toMatchObject({
      kind: "approval",
      title: "Run a command",
      subject: { kind: "command", command: "echo ok" },
    });
    run.session.answer(first?.key as string, { kind: "approval", choice: "deny" });
    await ended(run);
    expect([...tools(run.events).values()]).toMatchObject([
      { status: "declined", tool: { output: "The user denied this action." } },
    ]);
    expect(texts(run.events).at(-1)).toBe("The command did not run.");
  });

  test("a question answered and dismissed gives the stand-in the answers and the denial", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("question", []);
    const [first] = await request(run);
    run.session.answer(first?.key as string, {
      kind: "question",
      answers: [
        { chosen: ["Blue"], written: null },
        { chosen: ["Large", "Small"], written: "Medium" },
      ],
    });
    await ended(run);
    expect(JSON.parse(texts(run.events).at(-1)?.replace("Answers: ", "") ?? "null")).toEqual({
      "Which colour?": "Blue",
      "Which sizes?": "Large, Small, Medium",
    });
    await run.session.startTurn("question", []);
    const [, second] = await request(run, 2);
    run.session.answer(second?.key as string, { kind: "question", answers: null });
    await vi.waitFor(() => expect(texts(run.events).at(-1)).toMatch(/^Denied: /), wait);
    expect(texts(run.events).at(-1)).toBe(
      "Denied: The user dismissed the questions and did not answer them.",
    );
    expect([...tools(run.events).values()].at(-1)).toMatchObject({ status: "declined" });
  });

  test("a question is asked in full access too", async () => {
    const run = await openSession("full-access");
    await run.session.startTurn("question", []);
    const [first] = await request(run);
    expect(first?.details.kind).toBe("question");
  });

  test("a prompt sent twice with the same tool call is reported once, and the second is refused to Claude Code", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("ask-duplicate", []);
    const [first] = await request(run);
    await vi.waitFor(
      () => expect(run.raw).toContain("stderr: The second prompt was answered: deny"),
      wait,
    );
    run.session.answer(first?.key as string, { kind: "approval", choice: "allow-once" });
    await ended(run);
    expect(run.events.filter((event) => event.type === "request")).toHaveLength(1);
    expect(texts(run.events).at(-1)).toBe("Second prompt: refused\nStates: allow, error");
  });

  test("a prompt still open when the turn ends is answered to Claude Code with an error, so nothing is left waiting", async () => {
    const run = await openSession("ask");
    expect(await turn(run, "ask-abandoned")).toEqual({ type: "turn-ended", outcome: "done" });
    expect(await turn(run, "history")).toEqual({ type: "turn-ended", outcome: "done" });
    expect(texts(run.events).at(-1)).toBe("Bash: error");
  });

  test("a prompt Claude Code cancels is withdrawn, the turn goes on, and a late answer does nothing", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("withdraw", []);
    const [first] = await request(run);
    await vi.waitFor(
      () =>
        expect(run.events).toContainEqual({ type: "request-withdrawn", key: first?.key as string }),
      wait,
    );
    expect(await ended(run)).toEqual({ type: "turn-ended", outcome: "done" });
    const key = first?.key as string;
    expect(() => run.session.answer(key, { kind: "approval", choice: "allow-once" })).not.toThrow();
    expect(texts(run.events).at(-1)).toBe("The question went away.");
  });
});

describe("answer never throws", () => {
  const answers: Answer[] = [
    { kind: "approval", choice: "allow-once" },
    { kind: "approval", choice: "nonsense" },
    { kind: "question", answers: null },
    { kind: "question", answers: [{ chosen: ["x"], written: null }] },
    { kind: "trust", trusted: true },
  ];

  test("with no request open, with one open for an answer of another kind or that does not fit, and again after it was answered", async () => {
    const run = await openSession("ask");
    for (const answer of answers) {
      expect(() => run.session.answer("nothing", answer)).not.toThrow();
      expect(() => run.session.answer("", answer)).not.toThrow();
    }
    expect(() =>
      run.session.answer(undefined as unknown as string, undefined as never),
    ).not.toThrow();
    await run.session.startTurn("ask", []);
    const [first] = await request(run);
    const key = first?.key as string;
    expect(() => run.session.answer(key, { kind: "trust", trusted: true })).not.toThrow();
    await ended(run);
    expect([...tools(run.events).values()]).toMatchObject([{ status: "declined" }]);
    for (const answer of answers) expect(() => run.session.answer(key, answer)).not.toThrow();
  });

  test("with a request open when the session is closed, nothing is left waiting", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("ask", []);
    const [first] = await request(run);
    await run.session.close();
    for (const answer of answers) {
      expect(() => run.session.answer(first?.key as string, answer)).not.toThrow();
      expect(() => run.session.answer("x", answer)).not.toThrow();
    }
  });
});

describe("switching the mode", () => {
  test("a switch during a turn is taken, the turn goes on, the next turn runs in the new mode, and full access is taken too", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("slow", []);
    await vi.waitFor(() => expect(texts(run.events)).toHaveLength(1), wait);
    expect(await run.session.setMode("accept-edits")).toEqual({ outcome: "switched" });
    expect(run.events.map((event) => event.type)).not.toContain("turn-ended");
    run.session.interrupt();
    await ended(run);
    await turn(run, "mode");
    expect(texts(run.events).at(-1)).toContain("now: acceptEdits");
    expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
    await turn(run, "mode");
    expect(texts(run.events).at(-1)).toContain("now: bypassPermissions");
    expect(run.events.map((event) => event.type)).not.toContain("mode-refused");
    expect(run.drops).toEqual([]);
  });

  test("a reply that names another mode is refused with a text naming both, and the mode stays", async () => {
    const run = await openSession("auto");
    expect(await turn(run, "mode-refused")).toMatchObject({ outcome: "failed" });
    const refusal = await run.session.setMode("auto");
    expect(refusal).toEqual({
      outcome: "refused",
      text: 'Claude Code would not switch to the mode auto: it runs in its mode "default".',
    });
    expect(await run.session.setMode("ask")).toEqual({ outcome: "switched" });
    expect(await turn(run, "mode-refused")).toEqual({ type: "turn-ended", outcome: "done" });
    expect(texts(run.events).at(-1)).toBe("This turn runs in a mode nobody chose.");
  });

  test("an error response from Claude Code is a refusal with its text", async () => {
    const run = await openSession("ask");
    await turn(run, "mode-error");
    expect(await run.session.setMode("full-access")).toEqual({
      outcome: "refused",
      text: modeErrorText,
    });
  });

  test("a switch after the session was closed, and one after the process exited, are failed", async () => {
    const run = await openSession("ask");
    await turn(run, "exit");
    await vi.waitFor(() => expect(run.events.map((e) => e.type)).toContain("exited"), wait);
    expect(await run.session.setMode("auto")).toEqual({
      outcome: "failed",
      text: "Claude Code ended before it could switch to the mode auto.",
    });
    const other = await openSession("ask");
    await other.session.close();
    expect(await other.session.setMode("auto")).toMatchObject({ outcome: "failed" });
  });
});

function withoutBookkeeping(events: readonly AdapterEvent[]): string[] {
  return events
    .map((event) => event.type)
    .filter((type) => !["reference", "exited", "commands", "context"].includes(type));
}

describe("a mode Claude Code will not run in", () => {
  test("narrows the mode, fails the turn with the same text at once, discards the turn's own messages, and does not hold back the list of commands", async () => {
    const run = await openSession("auto");
    const end = await turn(run, "mode-refused");
    const refusal = run.events.find((event) => event.type === "mode-refused");
    expect(refusal).toEqual({
      type: "mode-refused",
      mode: "auto",
      text: 'Claude Code would not run in the mode auto: it started in its mode "default" instead.',
    });
    expect(end).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: (refusal as { text: string }).text,
      usagePending: true,
    });
    expect(withoutBookkeeping(run.events)).toEqual(["mode-refused", "turn-ended"]);
    expect(run.drops).toEqual([]);
    await vi.waitFor(() => expect(ofType(run, "commands")).toHaveLength(1), wait);
  });

  test("a root that refuses bypassing narrows full access, before the failed turn", async () => {
    const run = await openSession("full-access");
    await turn(run, "startup");
    expect(withoutBookkeeping(run.events)).toEqual(["mode-refused", "turn-ended"]);
    expect(run.events.find((event) => event.type === "mode-refused")).toEqual({
      type: "mode-refused",
      mode: "full-access",
      text: startupError,
    });
  });

  test("the same failure in another mode narrows nothing", async () => {
    const run = await openSession("ask");
    await turn(run, "startup");
    expect(withoutBookkeeping(run.events)).toEqual(["turn-ended"]);
  });
});

describe("StreamBatch", () => {
  test("lines of characters outside the BMP go in several entries, each of which the raw log keeps whole", () => {
    const entries: string[] = [];
    const batch = new StreamBatch((text) => entries.push(text));
    const line = JSON.stringify({ type: "stream_event", text: "\u{1F600}".repeat(500) });
    for (let index = 0; index < 200; index++) expect(batch.add(line)).toBe(true);
    batch.flush();
    expect(entries.length).toBeGreaterThan(1);
    for (const entry of entries) expect(entryText(entry)).toBe(entry);
    expect(entries.flatMap((entry) => JSON.parse(entry) as unknown[])).toHaveLength(200);
  });

  test("a line too long for an entry of its own is refused, and one that fits is taken", () => {
    const entries: string[] = [];
    const batch = new StreamBatch((text) => entries.push(text));
    expect(batch.add(`"${"x".repeat(maxEntryTextBytes / 3)}"`)).toBe(false);
    expect(batch.add(`"${"x".repeat(maxEntryTextBytes / 4)}"`)).toBe(true);
    batch.flush();
    expect(entries).toHaveLength(1);
    expect(entryText(entries[0]!)).toBe(entries[0]);
  });
});

test("readSignedIn answers a boolean loggedIn, and anything else is unknown", () => {
  expect(readSignedIn('{"loggedIn":true}')).toBe(true);
  expect(readSignedIn('{"loggedIn":false}')).toBe(false);
  for (const output of ["{}", '{"loggedIn":"yes"}', '{"loggedIn":0}', "null", "[]", "not json"])
    expect(readSignedIn(output), output).toBeUndefined();
});

const ofType = <T extends AdapterEvent["type"]>(run: Opened, type: T) =>
  run.events.filter((event): event is Extract<AdapterEvent, { type: T }> => event.type === type);

const takenKeys = (run: Opened) => ofType(run, "message-taken").map((event) => event.key);

async function firstTool(run: Opened, since = 0): Promise<void> {
  await vi.waitFor(() => expect(tools(run.events.slice(since)).size).toBeGreaterThan(0), wait);
}

function controlResponses(run: Opened): Record<string, unknown>[] {
  return run.raw.flatMap((entry) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(entry);
    } catch {
      return [];
    }
    const message = parsed as { type?: unknown; response?: { response?: Record<string, unknown> } };
    return message.type === "control_response" && message.response?.response
      ? [message.response.response]
      : [];
  });
}

describe("steering", () => {
  test("steers are taken at the stand-in's next step in the order handed, answered before the turn's own close, and the turn ends once, after them", async () => {
    const run = await openSession("full-access");
    await run.session.startTurn("steer", []);
    await firstTool(run);
    run.session.steer("k1", "Also reply blue", []);
    run.session.steer("k2", "second", []);
    expect((await ended(run)).type).toBe("turn-ended");
    expect(takenKeys(run)).toEqual(["k1", "k2"]);
    const takenAt = run.events.findIndex((event) => event.type === "message-taken");
    const endedAt = run.events.findIndex((event) => event.type === "turn-ended");
    expect(takenAt).toBeLessThan(endedAt);
    expect(texts(run.events)).toEqual([
      steerReply("Also reply blue"),
      steerReply("second"),
      steerClosingText,
    ]);
    expect(ofType(run, "turn-ended")).toEqual([{ type: "turn-ended", outcome: "done" }]);
  });

  test("steer-late: a result while a steer is untaken does not end the turn; the result after the stand-in takes it does", async () => {
    const run = await openSession("full-access");
    await run.session.startTurn("steer-late", []);
    await vi.waitFor(() => expect(texts(run.events)).toContain(steerLateText), wait);
    run.session.steer("k1", "one more thing", []);
    await ended(run);
    expect(takenKeys(run)).toEqual(["k1"]);
    expect(ofType(run, "turn-ended")).toHaveLength(1);
    expect(texts(run.events)).toEqual([steerLateText, steerReply("one more thing")]);
    expect(run.raw.join("\n").match(/"type":"result"/gu)).toHaveLength(2);
  });

  test(`steers handed before Claude Code's first init wait for it, ${maxSessionQueue} at most`, async () => {
    const run = await openSession("full-access");
    const turn = run.session.startTurn("steer", []);
    for (let index = 0; index <= maxSessionQueue; index++)
      run.session.steer(`k${index}`, `m${index}`, []);
    await turn;
    await ended(run);
    expect(takenKeys(run)).toEqual(
      Array.from({ length: maxSessionQueue }, (_, index) => `k${index}`),
    );
    expect(ofType(run, "turn-ended")).toHaveLength(1);
  });

  test("a stop with a steer untaken interrupts with the option that cancels it, ends the turn interrupted, and the stand-in plays nothing more", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("steer", []);
    await request(run);
    run.session.steer("k1", "Also reply blue", []);
    await setImmediate();
    run.session.interrupt();
    expect(await ended(run)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    const answer = controlResponses(run).find((response) => "still_queued" in response);
    expect(answer).toEqual({ still_queued: [], cancelled: [expect.any(String)] });
    expect(ofType(run, "message-pending")).toEqual([
      { type: "message-pending", key: "k1", pending: true },
      { type: "message-pending", key: "k1", pending: false },
    ]);
    expect(interruptOptions).toEqual({ cancelQueued: true });

    const since = run.events.length;
    expect(await turn(run, "models")).toEqual({ type: "turn-ended", outcome: "done" });
    expect(takenKeys(run)).toEqual([]);
    expect(texts(run.events.slice(since))).toEqual(["model: default\neffort: default"]);
    expect(ofType(run, "turn-ended")).toHaveLength(2);
  });

  test("a stop whose receipt says a steer stays queued ends the process, and the steer is never taken or answered", async () => {
    const run = await openSession("full-access", true, { flags: ["keeps-queued"] });
    await run.session.startTurn("steer", []);
    await firstTool(run);
    run.session.steer("k1", "Also reply blue", []);
    await setImmediate();
    run.session.interrupt();
    await vi.waitFor(() => expect(ofType(run, "exited")).toHaveLength(1), wait);
    expect(controlResponses(run).find((response) => "still_queued" in response)).toEqual({
      still_queued: [expect.any(String)],
      cancelled: [],
    });
    expect(ofType(run, "message-pending")).toEqual([
      { type: "message-pending", key: "k1", pending: true },
    ]);
    expect(run.events.slice(-2)).toEqual([
      { type: "turn-ended", outcome: "interrupted" },
      expect.objectContaining({ type: "exited" }),
    ]);
    expect(takenKeys(run)).toEqual([]);
    expect(texts(run.events)).toEqual([]);
  });

  test("a Claude Code whose init does not offer to cancel queued messages takes no steer, and the adapter declares steer only while inits offer it", async () => {
    let program = standIn(standInVersion, "no-cancel");
    const adapter = claudeCodeAdapter({ locate: () => program });
    expect(adapter.capabilities.steer).toBe(true);
    const run = await openSession("full-access", true, { adapter });
    await run.session.startTurn("steer", []);
    run.session.steer("early", "held until init", []);
    await firstTool(run);
    run.session.steer("late", "after init", []);
    await ended(run);
    expect(takenKeys(run)).toEqual([]);
    expect(texts(run.events)).toEqual([steerClosingText]);
    expect(ofType(run, "turn-ended")).toHaveLength(1);
    expect(adapter.capabilities.steer).toBe(false);
    expect(adapter.capabilities).toMatchObject({
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: false,
      subagents: true,
      stopSubagent: true,
      relayedServers: true,
      images: true,
      files: true,
      commands: true,
    });
    program = standIn(standInVersion);
    await turn(await openSession("full-access", true, { adapter }), "models");
    expect(adapter.capabilities.steer).toBe(true);
  });

  test("a steer handed to a turn that failed before any init is not written into the next turn", async () => {
    const run = await openSession("full-access");
    const failing = run.session.startTurn("unstarted", []);
    run.session.steer("k1", "models", []);
    await failing;
    expect(await ended(run)).toMatchObject({ type: "turn-ended", outcome: "failed" });
    expect(await turn(run, "models")).toEqual({ type: "turn-ended", outcome: "done" });
    expect(await turn(run, "models")).toEqual({ type: "turn-ended", outcome: "done" });
    expect(takenKeys(run)).toEqual([]);
    expect(ofType(run, "turn-ended")).toHaveLength(3);
  });

  test("a stop while the first message's image is still being read ends the turn, and the message is never written", async () => {
    const run = await openSession("full-access");
    const fifo = join(root, "slow.png");
    execFileSync("mkfifo", [fifo]);
    const starting = run.session.startTurn("slow", [
      { kind: "image", name: "slow.png", mediaType: "image/png", size: 3, path: fifo },
    ]);
    run.session.interrupt();
    await writeFile(fifo, "png");
    await starting;
    expect(ofType(run, "turn-ended")).toEqual([{ type: "turn-ended", outcome: "interrupted" }]);
    expect(await turn(run, "models")).toEqual({ type: "turn-ended", outcome: "done" });
    expect(run.raw.join("\n").match(/"subtype":"init"/gu)).toHaveLength(1);
  });

  test("a steer whose image cannot be read is not written, one line is logged, and the turn ends as it would", async () => {
    const run = await openSession("full-access");
    await run.session.startTurn("steer", []);
    await firstTool(run);
    run.session.steer("k1", "look", [
      {
        kind: "image",
        name: "gone.png",
        mediaType: "image/png",
        size: 10,
        path: join(root, "gone.png"),
      },
    ]);
    await ended(run);
    expect(takenKeys(run)).toEqual([]);
    expect(run.logs.filter((line) => line.startsWith("Cannot hand a steered message"))).toEqual([
      `Cannot hand a steered message to Claude Code in session s1: "${unreadableAttachmentText}"`,
    ]);
    expect(texts(run.events)).toEqual([steerClosingText]);
  });

  test("a steer written after the turn's result runs as Claude Code's next step of the turn, which ends at its result", async () => {
    const run = await openSession("full-access");
    const fifo = join(root, "slow.png");
    execFileSync("mkfifo", [fifo]);
    await run.session.startTurn("models", []);
    run.session.steer("k1", "look", [
      { kind: "image", name: "slow.png", mediaType: "image/png", size: 3, path: fifo },
    ]);
    await vi.waitFor(() => expect(ofType(run, "context")).toHaveLength(1), wait);
    expect(ofType(run, "turn-ended")).toEqual([]);
    writeFileSync(fifo, "png");
    expect(await ended(run)).toEqual({ type: "turn-ended", outcome: "done" });
    expect(takenKeys(run)).toEqual(["k1"]);
    expect(ofType(run, "turn-ended")).toHaveLength(1);
    expect(texts(run.events)).toEqual([
      "model: default\neffort: default",
      `image/png 3 bytes sha256 ${createHash("sha256").update("png").digest("hex")}`,
    ]);
  });

  test("steer never throws, before a turn, after a stop and after the session closed", async () => {
    const run = await openSession("full-access");
    expect(() => run.session.steer("k0", "no turn", [])).not.toThrow();
    await run.session.startTurn("slow", []);
    run.session.interrupt();
    expect(() => run.session.steer("k1", "stopping", [])).not.toThrow();
    await ended(run);
    await run.session.close();
    expect(() => run.session.steer("k2", "closed", [])).not.toThrow();
    expect(takenKeys(run)).toEqual([]);
  });
});

describe("models and effort", () => {
  test("Fast mode and Ultracode work at launch and each changes without losing the other", async () => {
    const run = await openSession("full-access", true, {
      model: "default",
      thinkingLevel: "high",
      fast: true,
      ultracode: true,
    });
    await turn(run, "models");
    expect(texts(run.events)).toEqual(["model: default\neffort: high + Ultracode + Fast"]);
    for (const enabled of [false, true]) {
      expect(await run.session.setModel("default", "high", true, enabled)).toEqual({
        outcome: "switched",
      });
      const since = run.events.length;
      await turn(run, "models");
      expect(texts(run.events.slice(since))).toEqual([
        "model: default\neffort: high + Ultracode" + (enabled ? " + Fast" : ""),
      ]);
    }
    for (const enabled of [false, true]) {
      expect(await run.session.setModel("default", "high", enabled, true)).toEqual({
        outcome: "switched",
      });
      const since = run.events.length;
      await turn(run, "models");
      expect(texts(run.events.slice(since))).toEqual([
        "model: default\neffort: high" + (enabled ? " + Ultracode" : "") + " + Fast",
      ]);
    }
  });
  test("a level the list offers and the Agent SDK's types do not name is passed at open and on a switch", async () => {
    const run = await openSession("full-access", true, {
      model: "stand-in-refused",
      thinkingLevel: "ultra",
    });
    await turn(run, "models");
    expect(texts(run.events)).toEqual(["model: stand-in-refused\neffort: ultra"]);
    expect(await run.session.setModel("default", "low")).toEqual({ outcome: "switched" });
    expect(await run.session.setModel("default", "ultra")).toEqual({ outcome: "switched" });
    const since = run.events.length;
    await turn(run, "models");
    expect(texts(run.events.slice(since))).toEqual(["model: default\neffort: ultra"]);
  });

  test("a refused level whose model cannot be put back ends the process before the refusal is given", async () => {
    const run = await openSession("full-access", true, { model: "stand-in-refused" });
    await turn(run, "models");
    expect(await run.session.setModel("default", "bogus")).toEqual({
      outcome: "refused",
      text: "The stand-in does not know the effort level bogus",
    });
    expect(run.events.at(-1)).toMatchObject({ type: "exited" });
    expect(ofType(run, "turn-ended")).toHaveLength(1);
    expect(run.logs).toContain(
      `Cannot put back the model of Claude Code in session s1: "${refusedModelText}"`,
    );
  });

  test("a model that cannot be put back during a turn fails the turn with a text that says why, before the exit", async () => {
    const run = await openSession("full-access", true, { model: "stand-in-refused" });
    await run.session.startTurn("slow", []);
    await vi.waitFor(() => expect(ofType(run, "reference")).toHaveLength(1), wait);
    expect(await run.session.setModel("default", "bogus")).toMatchObject({ outcome: "refused" });
    expect(run.events.slice(-2)).toEqual([
      { type: "turn-ended", outcome: "failed", error: modelNotRestoredText },
      expect.objectContaining({ type: "exited" }),
    ]);
  });

  test("Claude Code that never writes is ended, and its turn fails with a text that says why", async () => {
    const clock = new TestClock();
    const locate = () => standIn(standInVersion, "mute");
    const run = await openSession("full-access", true, {
      adapter: claudeCodeAdapter({ locate, clock }),
    });
    await run.session.startTurn("hello", []);
    clock.advance(firstLineMs - 1);
    expect(run.events).toEqual([]);
    clock.advance(1);
    await vi.waitFor(() => expect(ofType(run, "exited")).toHaveLength(1), wait);
    expect(run.events).toEqual([
      { type: "turn-ended", outcome: "failed", error: silentText },
      expect.objectContaining({ type: "exited" }),
    ]);
  });

  test("a null level goes back to the one the person saved for the model", async () => {
    const run = await openSession("full-access", true, {
      model: "stand-in-large",
      thinkingLevel: "high",
      flags: ["states-settings"],
    });
    await turn(run, "models");
    const switched = async (model: string) => {
      expect(await run.session.setModel(model, null)).toEqual({ outcome: "switched" });
      const since = run.events.length;
      await turn(run, "models");
      return texts(run.events.slice(since));
    };
    expect(await switched("stand-in-small")).toEqual(["model: stand-in-small\neffort: max"]);
    expect(await switched("stand-in-large")).toEqual(["model: stand-in-large\neffort: default"]);
  });

  test("no model goes back to the one the person saved, with its level", async () => {
    const run = await openSession("full-access", true, {
      model: "stand-in-large",
      thinkingLevel: "high",
      flags: ["states-general-settings"],
    });
    await turn(run, "models");
    const switched = async (model: string | null, level: string | null) => {
      const result = await run.session.setModel(model, level);
      const since = run.events.length;
      await turn(run, "models");
      return [result.outcome, ...texts(run.events.slice(since))];
    };
    const saved = "model: stand-in-small-1\neffort: max";
    expect(await switched(null, null)).toEqual(["switched", saved]);
    expect(await switched("stand-in-large", null)).toEqual([
      "switched",
      "model: stand-in-large\neffort: medium",
    ]);
    expect(await switched(null, null)).toEqual(["switched", saved]);
    expect(await switched("stand-in-large", "bogus")).toEqual(["refused", saved]);
  });

  test("the model in the agent's environment wins over the saved one", async () => {
    const run = await openSession("full-access", true, {
      model: "stand-in-small",
      flags: ["states-general-settings"],
      env: { ANTHROPIC_MODEL: "stand-in-large" },
    });
    await turn(run, "models");
    expect(await run.session.setModel(null, "low")).toEqual({ outcome: "switched" });
    const since = run.events.length;
    await turn(run, "models");
    expect(texts(run.events.slice(since))).toEqual(["model: stand-in-large\neffort: low"]);
  });

  test("a model Claude Code refuses is refused with its text, and the model stays", async () => {
    const run = await openSession("full-access");
    await turn(run, "models");
    expect(await run.session.setModel("stand-in-refused", "low")).toEqual({
      outcome: "refused",
      text: refusedModelText,
    });
    const since = run.events.length;
    await turn(run, "models");
    expect(texts(run.events.slice(since))).toEqual(["model: default\neffort: default"]);
  });

  test("a level Claude Code refuses is refused, and the model it had is put back", async () => {
    const run = await openSession("full-access", true, { model: "default", thinkingLevel: "low" });
    await turn(run, "models");
    expect(await run.session.setModel("stand-in-small", "bogus")).toEqual({
      outcome: "refused",
      text: "The stand-in does not know the effort level bogus",
    });
    const since = run.events.length;
    await turn(run, "models");
    expect(texts(run.events.slice(since))).toEqual(["model: default\neffort: low"]);
  });

  test("a switch after the session closed fails", async () => {
    const run = await openSession("full-access");
    await run.session.close();
    expect(await run.session.setModel("stand-in-small", null)).toEqual({
      outcome: "failed",
      text: "Claude Code ended before it could switch to the model stand-in-small.",
    });
  });

  test("the adapter lists the stand-in's models, and rejects with the text for people when Claude Code is not installed", async () => {
    const signal = new AbortController().signal;
    const env = { PATH: process.env.PATH ?? "", HOME: home };
    const listed = await claudeCodeAdapter({ locate: () => standIn(standInVersion) }).listModels({
      clean: plainText,
      env,
      signal,
    });
    expect(listed.map((model) => [model.id, model.default])).toEqual([
      ["stand-in-large", true],
      ["stand-in-small", false],
      ["stand-in-refused", false],
    ]);
    await expect(
      claudeCodeAdapter({ locate: () => undefined }).listModels({ clean: plainText, env, signal }),
    ).rejects.toThrow(notInstalledText);
  });

  test("the adapter adds the resets read with the machine's sign-in and redeems one by handle", async () => {
    const signal = new AbortController().signal;
    const env = { PATH: process.env.PATH ?? "", HOME: home };
    const agents: string[] = [];
    const requestId = "8c3d4055-a87d-852f-8304-e303890c1351";
    const answers = [
      {
        cedar_ember: {
          eligible: true,
          grants: [{ id: "g1", type: "weekly", usable_now: true, resets_left: 2 }],
        },
      },
      { result: "reset" },
    ];
    const files: Record<string, string> = {
      [join(home, ".claude", ".credentials.json")]: JSON.stringify({
        claudeAiOauth: { accessToken: "t" },
      }),
      [join(home, ".claude.json")]: JSON.stringify({ oauthAccount: { organizationUuid: "o" } }),
    };
    const resets = new ClaudeResets({
      platform: "linux",
      readFile: async (path) => files[path] ?? Promise.reject(new Error("missing")),
      fetch: (async (_url: string, init: RequestInit) => {
        if (init.method === "POST")
          expect(JSON.parse(init.body as string)).toMatchObject({ request_id: requestId });
        agents.push(new Headers(init.headers).get("user-agent") ?? "");
        return Response.json(answers.shift());
      }) as typeof fetch,
    });
    const adapter = claudeCodeAdapter({ locate: () => standIn(standInVersion), resets });
    expect(adapter.capabilities.spendReset).toBe(true);
    const limits = await adapter.readLimits!({ clean: plainText, env, signal });
    expect(limits.banked).toBeNull();
    expect(limits.credits).toEqual([
      { kind: "weekly", count: 2, expiresAt: null, handle: expect.any(String) },
    ]);
    await expect(adapter.spendReset!({ clean: plainText, env, signal })).rejects.toThrow(
      "Choose which",
    );
    await adapter.spendReset!(
      { clean: plainText, env, signal },
      undefined,
      limits.credits![0]!.handle,
      requestId,
    );
    expect(agents).toEqual(Array(2).fill(`claude-cli/${standInVersion} (external, cli)`));
    expect(claudeCodeAdapter({ locate: () => undefined }).capabilities.spendReset).toBe(false);
  });
});

const compactionItems = (run: Opened) =>
  run.events.flatMap((event) =>
    (event.type === "item-added" || event.type === "item-changed") &&
    event.content.kind === "compaction"
      ? [event.content]
      : [],
  );

describe("compaction and the context figure", () => {
  test("compact writes Claude Code's command: a manual compaction, done with its tokens, then a smaller context figure, and a message of /compact with instructions is manual too", async () => {
    const run = await openSession("full-access");
    await turn(run, "models");
    await vi.waitFor(() => expect(ofType(run, "context")).toHaveLength(1), wait);
    expect(ofType(run, "context")).toEqual([
      { type: "context", used: contextTokensBeforeCompaction, limit: contextWindow },
    ]);
    const since = run.events.length;
    await run.session.compact();
    expect(await ended(run, since)).toEqual({ type: "turn-ended", outcome: "done" });
    expect(compactionItems(run)).toEqual([
      {
        kind: "compaction",
        trigger: "manual",
        status: "running",
        tokensBefore: null,
        tokensAfter: null,
      },
      {
        kind: "compaction",
        trigger: "manual",
        status: "done",
        tokensBefore: contextTokensBeforeCompaction,
        tokensAfter: contextTokensAfterCompaction,
      },
    ]);
    await vi.waitFor(
      () =>
        expect(ofType(run, "context").at(-1)).toEqual({
          type: "context",
          used: contextTokensAfterCompaction,
          limit: contextWindow,
        }),
      wait,
    );
    await turn(run, "/compact keep the plan");
    expect(
      compactionItems(run)
        .slice(2)
        .map((item) => [item.trigger, item.status]),
    ).toEqual([
      ["manual", "running"],
      ["manual", "done"],
    ]);
  });

  test("a /compact steered into a running turn is manual from its start and follows its message, with its init after the compaction", async () => {
    const run = await openSession("full-access", true, { flags: ["compacts-after-init"] });
    await run.session.startTurn("steer", []);
    await firstTool(run);
    run.session.steer("k1", "/compact keep this", []);
    expect(await ended(run)).toEqual({ type: "turn-ended", outcome: "done" });
    expect(compactionItems(run).map((item) => [item.trigger, item.status])).toEqual([
      ["manual", "running"],
      ["manual", "done"],
    ]);
    expect(takenKeys(run)).toEqual(["k1"]);
    const taken = run.events.findIndex((event) => event.type === "message-taken");
    const compacting = run.events.findIndex(
      (event) => event.type === "item-added" && event.content.kind === "compaction",
    );
    expect(taken).toBeLessThan(compacting);
    expect(ofType(run, "turn-ended")).toHaveLength(1);
  });

  test("only manual compaction failure overrides command success", async () => {
    const run = await openSession("full-access");
    const manual = await turn(run, failingCompactCommand);
    const automatic = await turn(run, "compact-fail");
    expect([manual, automatic]).toMatchObject([
      { outcome: "failed", error: compactErrorText },
      { outcome: "done" },
    ]);
    expect(compactionItems(run).at(-1)).toMatchObject({ trigger: "auto", status: "failed" });
  });

  test("compact-auto: an auto compaction inside the user's turn, between its texts, and compact-fail fails with the stand-in's error", async () => {
    const run = await openSession("full-access");
    await turn(run, "compact-auto");
    expect(compactionItems(run).map((item) => [item.trigger, item.status])).toEqual([
      ["auto", "running"],
      ["auto", "done"],
    ]);
    expect(texts(run.events)).toEqual(autoCompactText);
    await turn(run, "compact-fail");
    expect(compactionItems(run).at(-1)).toEqual({
      kind: "compaction",
      trigger: "auto",
      status: "failed",
      tokensBefore: null,
      tokensAfter: null,
      error: compactErrorText,
    });
  });
});

describe("commands", () => {
  test("the list is reported at the process's start without the terminal's commands, and again when it changes, and a local command's output is a message", async () => {
    const run = await openSession("full-access");
    await turn(run, "models");
    await turn(run, "commands");
    const lists = ofType(run, "commands").map((event) => event.commands.map((c) => c.name));
    expect(lists[0]).toEqual(["compact", "review"]);
    expect(lists.at(-1)).toEqual(["compact", "review", "deploy"]);
    expect(ofType(run, "commands").at(-1)?.commands.at(-1)).toEqual({
      name: "deploy",
      description: null,
      hint: "<target>",
    });
    expect(
      run.events.find(
        (event) => event.type === "item-added" && event.key.startsWith("local-output/"),
      ),
    ).toEqual({
      type: "item-added",
      key: "local-output/0",
      content: {
        kind: "agent",
        author: "Claude Code",
        model: null,
        text: localOutputText,
        streaming: false,
      },
    });
  });
});

describe("attachments", () => {
  test("a turn whose image cannot be read rejects with a text for people, and in the next look two images arrive whole as blocks with their media types, and a file as its path", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 4, 5]);
    writeFileSync(join(root, "a.png"), png);
    writeFileSync(join(root, "b.jpg"), jpeg);
    const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    const run = await openSession("full-access");
    await expect(
      run.session.startTurn("look", [
        {
          kind: "image",
          name: "gone.png",
          mediaType: "image/png",
          size: 1,
          path: join(root, "gone.png"),
        },
      ]),
    ).rejects.toThrow(unreadableAttachmentText);
    const since = run.events.length;
    await run.session.startTurn("look", [
      {
        kind: "image",
        name: "a.png",
        mediaType: "image/png",
        size: png.length,
        path: join(root, "a.png"),
      },
      { kind: "file", name: "notes.txt", mediaType: null, size: 3, path: join(root, "notes.txt") },
      {
        kind: "image",
        name: "b.jpg",
        mediaType: "image/jpeg",
        size: jpeg.length,
        path: join(root, "b.jpg"),
      },
    ]);
    await ended(run, since);
    expect(texts(run.events)).toEqual([
      [
        `Attached file: ${join(root, "notes.txt")}`,
        `image/png ${png.length} bytes sha256 ${sha(png)}`,
        `image/jpeg ${jpeg.length} bytes sha256 ${sha(jpeg)}`,
      ].join("\n"),
    ]);
  });

  test("a /compact stopped while its image is read leaves the next automatic compaction automatic", async () => {
    const run = await openSession("full-access");
    const fifo = join(root, "slow.png");
    execFileSync("mkfifo", [fifo]);
    const starting = run.session.startTurn("/compact", [
      { kind: "image", name: "slow.png", mediaType: "image/png", size: 3, path: fifo },
    ]);
    run.session.interrupt();
    await writeFile(fifo, "png");
    await starting;
    const since = run.events.length;
    await run.session.startTurn("compact-auto", []);
    await ended(run, since);
    expect(compactionItems(run).map((item) => item.trigger)).toEqual(["auto", "auto"]);
  });
});

test("a late notification and resumed run leave the turn usage counted once", async () => {
  const run = await openSession("full-access");
  expect(await turn(run, "task-late")).toMatchObject({ outcome: "done" });
  const versions = () =>
    run.events.flatMap((event) =>
      (event.type === "item-added" || event.type === "item-changed") &&
      event.content.kind === "subagent"
        ? [event.content]
        : [],
    );
  await vi.waitFor(() => expect(versions().at(-1)).toMatchObject({ result: "Second" }), wait);
  expect(versions()).toMatchObject([
    { status: "running" },
    { progress: { tokens: 500 } },
    { result: "First" },
    { status: "running" },
    { result: "Second", progress: { tokens: 999 } },
  ]);
  expect(run.events.filter((event) => event.type === "usage")).toMatchObject([
    { model: "m", input: 2, output: 2, cost: 2 },
  ]);
});

test("a stop_task reply without a notification never confirms a stop", async () => {
  const clock = new TestClock();
  const adapter = claudeCodeAdapter({ locate: () => standIn(standInVersion), clock });
  const run = await openSession("full-access", true, { adapter });
  await run.session.startTurn("task-timeout", []);
  const key = await vi.waitFor(() => {
    const event = run.events.find((event) => event.type === "item-added");
    if (!event) throw new Error("Waiting for a task");
    return event.key;
  }, wait);
  const before = run.raw.length;
  const stopped = run.session.stopSubagent!(key);
  await vi.waitFor(
    () =>
      expect(
        run.raw
          .slice(before)
          .some((line) => line.includes('"control_response"') && line.includes('"response":{}')),
      ).toBe(true),
    wait,
  );
  clock.advance(10_000);
  await expect(stopped).resolves.toMatchObject({ outcome: "failed" });
  run.session.interrupt();
  expect(await ended(run)).toMatchObject({ outcome: "interrupted" });
});

test("Claude Code reports only each turn's increments and gives the rounding remainder to the largest share", async () => {
  const run = await openSession("full-access");
  for (const text of ["usage-one", "usage-two", "usage-zero", "usage-three", "usage-reset"]) {
    expect(await turn(run, text)).toMatchObject({ outcome: "done" });
  }
  expect(run.events.filter((e) => e.type === "usage")).toMatchObject([
    { model: "first", input: 10, output: 4, reasoning: 3, cost: 8 },
    { model: "second", input: 10, output: 5, reasoning: null, cost: 3 },
    { model: "first", input: 10, output: 2, cacheRead: 10, cacheWrite: 10, reasoning: 2, cost: 2 },
    { model: "second", input: 10, output: 2, cost: 5 },
    { model: "first", input: 15, output: 3, reasoning: 3, cost: 3 },
    { model: "second", input: 15, output: 3, cost: 2 },
    { model: "first", input: 1, output: 2, reasoning: 1, cost: 0 },
    { model: "second", input: 1, output: 3, cost: 4 },
  ]);
  expect(run.drops).toEqual([]);
});

describe("a copy of a conversation", () => {
  test.each([false, true])(
    "manual compaction saves the copy's reference (at a point: %s)",
    async (atPoint) => {
      const original = await openSession("full-access");
      await turn(original, "remember one");
      const reference = ofType(original, "reference")[0]!.reference;
      const copy = await openSession("full-access", true, {
        copyOf: { reference, ...(atPoint && { upTo: ofType(original, "point")[0]!.point }) },
      });
      await turn(copy, "/compact");
      expect(compactionItems(copy).at(-1)?.status).toBe("done");
      expect(ofType(copy, "reference")).toHaveLength(1);
      expect(ofType(copy, "reference")[0]!.reference).not.toBe(reference);
    },
  );

  test("has its own reference, knows the original and reports only its own usage", async () => {
    const original = await openSession("full-access");
    await turn(original, "mode");
    await turn(original, "usage-10");
    const [source] = ofType(original, "reference");
    const copy = await openSession("full-access", true, {
      copyOf: { reference: source!.reference },
      usageSoFar: ofType(original, "usage").at(-1)?.totals,
    });
    await turn(copy, "mode");
    expect(texts(copy.events)[0]).toContain(`resumed: ${source!.reference}`);
    const [own] = ofType(copy, "reference");
    expect(own!.reference).toMatch(/^[0-9a-f-]{36}$/);
    expect(own!.reference).not.toBe(source!.reference);
    await turn(copy, "usage-15");
    expect(ofType(copy, "usage")).toMatchObject([{ input: 5, cost: 5 }]);
  });

  test("ends at the point it is given, also in a copy of the copy", async () => {
    const original = await openSession("full-access");
    for (const text of ["remember one", "remember two", "remember three"])
      await turn(original, text);
    const [{ reference }] = ofType(original, "reference") as [
      { type: "reference"; reference: string },
    ];
    const points = ofType(original, "point").map(({ point }) => point);
    expect(points).toHaveLength(3);
    const copy = await openSession("full-access", true, {
      copyOf: { reference, upTo: points[1]! },
    });
    await turn(copy, "remember");
    expect(texts(copy.events)).toEqual(["I know: remember one | remember two | remember"]);
    const [own] = ofType(copy, "reference");
    const again = await openSession("full-access", true, {
      copyOf: { reference: own!.reference, upTo: points[0]! },
    });
    await turn(again, "remember");
    expect(texts(again.events)).toEqual(["I know: remember one | remember"]);
  });

  test("of a point Claude Code cannot find is reported gone", async () => {
    const original = await openSession("full-access");
    await turn(original, "remember one");
    const copy = await openSession("full-access", true, {
      copyOf: {
        reference: ofType(original, "reference")[0]!.reference,
        upTo: { after: "00000000-0000-4000-8000-000000000009" },
      },
    });
    await copy.session.startTurn("remember", []);
    await vi.waitFor(() => expect(ofType(copy, "conversation-gone")).toHaveLength(1), wait);
    expect(ofType(copy, "turn-ended")).toEqual([]);
  });

  test("of a conversation Claude Code cannot find is reported gone", async () => {
    const copy = await openSession("full-access", true, {
      copyOf: { reference: "00000000-0000-4000-8000-000000000009" },
    });
    await copy.session.startTurn("mode", []);
    await vi.waitFor(() => expect(ofType(copy, "conversation-gone")).toHaveLength(1), wait);
    expect(ofType(copy, "reference")).toEqual([]);
  });
});

test("an ordinary resume without saved usage counts the full first reading", async () => {
  const original = await openSession("full-access");
  await turn(original, "mode");
  const run = await openSession("full-access", true, {
    reference: ofType(original, "reference")[0]!.reference,
  });
  await turn(run, "usage-zero");
  await turn(run, "usage-10");
  await turn(run, "usage-15");
  expect(ofType(run, "usage")).toMatchObject([
    { input: 10, cost: 10 },
    { input: 5, cost: 5 },
  ]);
});

test.each(["imported", "copy"])(
  "the first paid turn counts once without saved usage (%s)",
  async (kind) => {
    const original = await openSession("full-access");
    await turn(original, "mode");
    await turn(original, "usage-10");
    const reference = ofType(original, "reference")[0]!.reference;
    const run = await openSession("full-access", true, {
      imported: true,
      ...(kind === "copy" ? { copyOf: { reference } } : { reference }),
    });
    await turn(run, "usage-zero");
    await turn(run, "usage-12");
    await turn(run, "usage-15");
    expect(ofType(run, "usage")).toMatchObject([
      { input: 2, output: 2, cost: 2 },
      { input: 3, cost: 3 },
    ]);
  },
);

test("a zeroed first result after a resume leaves the stored totals in place", async () => {
  const original = await openSession("full-access");
  await turn(original, "mode");
  await turn(original, "usage-one");
  const last = original.events.filter((e) => e.type === "usage").at(-1);
  expect(last?.totals).toBeDefined();
  const run = await openSession("full-access", true, {
    reference: ofType(original, "reference")[0]!.reference,
    usageSoFar: last?.totals,
  });
  await turn(run, "usage-zero");
  await turn(run, "usage-resumed");
  await turn(run, "usage-two");
  expect(run.events.filter((e) => e.type === "usage")).toMatchObject([
    { model: "second", input: 0, output: 2, cost: 4 },
    { model: "first", input: 10, output: 2, reasoning: 2, cost: 3 },
    { model: "second", input: 10, output: 0, cost: 0 },
  ]);
});

test.each(["usage-too-much", "usage-bad-thinking"])(
  "%s cannot replace the last accepted totals",
  async (bad) => {
    const run = await openSession("full-access");
    for (const text of ["usage-10", bad, "usage-15"])
      expect(await turn(run, text)).toMatchObject({ outcome: "done" });
    expect(run.events.filter((e) => e.type === "usage")).toMatchObject([
      { input: 10, cost: 10 },
      { input: 5, cost: 5 },
    ]);
    expect(run.drops).toHaveLength(1);
  },
);

describe("Claude Code output", () => {
  function capture() {
    const events: AdapterEvent[] = [];
    const raw: string[] = [];
    const token = randomBytes(32).toString("base64url");
    const output = new ClaudeCodeOutput(
      { report: (e) => events.push(e), rawLog: (line) => raw.push(line) },
      token,
    );
    return { output, token, events, raw };
  }

  test("a large delta copies only the undecided tail", () => {
    const { output, token, events } = capture();
    const copy = vi.spyOn(itemSize, "copyText");
    try {
      const prefix = token.slice(0, 24);
      const size = 2 * 1024 * 1024;
      output.report({ type: "text-appended", key: "a", text: ".".repeat(size) + prefix });
      expect(copy.mock.calls.map(([text]) => Buffer.byteLength(text))).toEqual([24]);
      const first = events[0];
      expect(first?.type === "text-appended" && first.text.length).toBe(size);
      output.report({ type: "text-appended", key: "a", text: token.slice(24) });
      expect(events[1]).toMatchObject({ text: "[secret]" });
    } finally {
      copy.mockRestore();
    }
  });

  test("keeps independent tails, releases ordinary text at the end and forgets the value on exit", () => {
    const { output, token, events } = capture();
    const append = (key: string, text: string) =>
      output.report({ type: "text-appended", key, text });
    for (let split = 1; split < token.length; split++) {
      append("reply", token.slice(0, split));
      expect(events.length).toBe(split - 1);
      append("reply", token.slice(split));
    }
    expect(events.every((e) => e.type === "text-appended" && e.text === "[secret]")).toBe(true);
    events.length = 0;
    const start = token.slice(0, 9);
    append("a", start);
    append("b", start);
    append("a", token.slice(9));
    append("b", "!");
    append("c", start);
    output.report({ type: "turn-ended", outcome: "interrupted" });
    const pieces = events.flatMap((e) => (e.type === "text-appended" ? [e.text] : []));
    expect(pieces.join("") === "[secret]" + start + "!" + start).toBe(true);
    output.report({ type: "exited", code: 0, signal: null });
    expect(output.scrub(token) === token).toBe(true);
  });

  test("holds at most one pending tail per available message slot", () => {
    const { output, token, events } = capture();
    for (let i = 0; i <= maxOpenMessages; i++) {
      output.report({ type: "text-appended", key: String(i), text: token.slice(0, 5) });
    }
    expect(events.length).toBe(1);
    expect(
      events.some(
        (e) =>
          e.type === "text-appended" && e.key === String(maxOpenMessages) && e.text === "[secret]",
      ),
    ).toBe(true);
    output.report({ type: "turn-ended", outcome: "done" });
    expect(events.length).toBe(maxOpenMessages + 2);
  });

  test("a complete reply replaces a pending tail, and notices and errors are scrubbed too", () => {
    const { output, token, events } = capture();
    output.report({ type: "text-appended", key: "a", text: token.slice(0, 8) });
    output.report({
      type: "item-changed",
      key: "a",
      content: { kind: "agent", streaming: false, text: token },
    });
    output.report({ type: "item-added", key: "n", content: { kind: "notice", text: token } });
    output.report({ type: "turn-ended", outcome: "failed", error: token });
    expect(JSON.stringify(events).includes(token)).toBe(false);
    expect(events).toHaveLength(3);
    expect(JSON.stringify(events).match(/\[secret\]/gu)).toHaveLength(3);
  });

  test("raw input deltas keep their original boundaries for ordinary text, and span log batches", () => {
    const { output, token, raw } = capture();
    const input = (partial_json: string) => {
      const message = {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 3,
          delta: { type: "input_json_delta", partial_json },
        },
      };
      output.raw(JSON.stringify(message), message);
    };
    const prefix = token.slice(0, 20);
    input(prefix);
    input("!");
    output.flush();
    const read = () =>
      raw
        .flatMap((line) => JSON.parse(line) as { event: { delta: { partial_json: string } } }[])
        .map((m) => m.event.delta.partial_json);
    expect(JSON.stringify(read()) === JSON.stringify([prefix, "!"])).toBe(true);
    raw.length = 0;
    input(prefix);
    for (let i = 0; i < 500; i++) input("");
    expect(raw.length).toBeGreaterThan(0);
    expect(raw.some((line) => line.includes(prefix))).toBe(false);
    input(token.slice(20));
    output.flush();
    expect(read().join("") === "[secret]").toBe(true);
  });
});

describe("Whaleshark's tools", () => {
  let tools: AdapterTools;

  beforeEach(() => {
    tools = {
      url: "http://127.0.0.1:9/mcp",
      token: randomBytes(32).toString("base64url"),
      servers: [],
      preAllowed: ["show_message"],
    };
  });

  async function openedWithOptions(choices: OpenChoices, mode: PermissionMode = "ask") {
    const query = vi.spyOn(sdk, "query");
    try {
      const run = await openSession(mode, false, choices);
      const options = query.mock.calls[0]?.[0].options;
      if (!options?.canUseTool) throw new Error("No permission callback");
      return { run, options, ask: options.canUseTool };
    } finally {
      query.mockRestore();
    }
  }

  test("checks names before delivery, withdraws refusals and asks about a relayed show_message", async () => {
    const confirmed: string[][] = [];
    const servers = ["taken", "has_dot", "notes", "refused"].map((name) => ({
      name,
      url: tools.url + "/s/" + name,
    }));
    const run = await openSession("ask", true, {
      tools: { ...tools, servers, confirmServers: (names) => confirmed.push([...names]) },
    });
    await run.session.startTurn("mcp-relayed", []);
    expect(confirmed).toEqual([["notes", "refused"], ["notes"]]);
    const [prompt] = await request(run);
    run.session.answer(prompt!.key, { kind: "approval", choice: "deny" });
    await ended(run);
    const later = turn(run, "mcp-user-server");
    const [, next] = await request(run, 2);
    run.session.answer(next!.key, { kind: "approval", choice: "deny" });
    await later;
    expect(confirmed.at(-1)).toEqual([]);
    const notices = run.events.flatMap((event) =>
      event.type === "item-added" && event.content.kind === "notice" ? [event.content.text] : [],
    );
    for (const { name } of servers)
      expect(notices.filter((text) => String(text).includes("server " + name + "."))).toHaveLength(
        1,
      );
    const output = JSON.stringify([run.events, run.logs, run.raw]);
    for (const privateText of ["status-private-", "private-refusal-", tools.token])
      expect(output.includes(privateText)).toBe(false);
  });

  test("even a value echoed by the process is kept out of the raw log and timeline", async () => {
    const run = await openSession("ask", true, { tools });
    await turn(run, `look\nAttached file: ${tools.token}`);
    expect(JSON.stringify([run.raw, run.events, run.logs]).includes(tools.token)).toBe(false);
    expect(texts(run.events)).toEqual(["Attached file: [secret]"]);
  });

  test("every piece of a streamed reply is scrubbed before reporting and logging", async () => {
    const run = await openSession("ask", true, { tools });
    await run.session.startTurn("mcp-stream", []);
    await vi.waitFor(() => {
      const agent = ofType(run, "item-added").find((e) => e.content.kind === "agent");
      expect(
        ofType(run, "text-appended").some((e) => e.key === agent?.key && e.text.endsWith(".")),
      ).toBe(true);
    }, wait);
    run.session.interrupt();
    await ended(run);
    const streamed = ofType(run, "text-appended")
      .map((e) => e.text)
      .join("");
    expect(streamed === "thinking [secret].reply [secret].").toBe(true);
    const raw = run.raw
      .filter((line) => line.startsWith("["))
      .flatMap(
        (line) => JSON.parse(line) as { event: { delta?: { text?: string; thinking?: string } } }[],
      );
    expect(
      raw.map(({ event: { delta } }) => delta?.text ?? delta?.thinking ?? "").join("") === streamed,
    ).toBe(true);
  });

  test("tool input and output, standard error and turn errors use the same replacement", async () => {
    const run = await openSession("ask", true, { tools });
    const end = await turn(run, "mcp-output");
    await run.session.close();
    expect(JSON.stringify([run.raw, run.events, run.logs]).includes(tools.token)).toBe(false);
    expect(run.raw.includes("stderr: diagnostic [secret]")).toBe(true);
    expect(end).toMatchObject({ outcome: "failed", error: "error [secret]" });
    expect(
      run.events.find((e) => e.type === "item-changed" && e.content.kind === "tool"),
    ).toMatchObject({
      content: {
        tool: { input: JSON.stringify({ query: "[secret]" }), output: "output [secret]" },
      },
    });
  });

  test.each([
    ["mcp-failed", [], "failed"],
    ["mcp-not-applied", ["mcp-not-applied"], "not applied"],
    ["mcp-not-applied", ["mcp-omitted"], "not applied"],
    ["mcp-user-server", [], "user configuration"],
  ] satisfies [string, StandInFlag[], string][])(
    "%s with %j gives one notice and log line",
    async (script, flags, reason) => {
      const run = await openSession("full-access", true, { tools, flags });
      for (const text of [script, script])
        expect(await turn(run, text)).toMatchObject({ outcome: "done" });
      const notices = run.events.flatMap((event) =>
        event.type === "item-added" && event.content.kind === "notice" ? [event.content.text] : [],
      );
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain(reason);
      expect(
        run.logs.filter((line) => line.includes("did not take Whaleshark's tools")),
      ).toHaveLength(1);
      expect(run.logs.some((line) => line.includes(reason))).toBe(true);
    },
  );

  const host = { name: "whaleshark", source: "dynamic" };
  const show = "mcp__whaleshark__show_message";
  test("pre-allows the dynamic tool in accept-edits, auto and full access", async () => {
    for (const mode of ["accept-edits", "auto", "full-access"] as const) {
      const { run, ask } = await openedWithOptions({ tools }, mode);
      const input = { text: "example" };
      const answer = ask(show, input, {
        signal: new AbortController().signal,
        toolUseID: "call",
        requestId: "r",
        mcpServer: host,
      });
      expect(run.events.some((e) => e.type === "request")).toBe(false);
      expect(await answer).toMatchObject({ behavior: "allow", updatedInput: input });
    }
  });

  test("a tool that asks the person itself goes without a second request, except in auto", async () => {
    const create = "mcp__whaleshark__schedule_create";
    const choices = { tools: { ...tools, asksPerson: ["schedule_create"] } };
    for (const [mode, mcpServer, through] of [
      ["ask", host, true],
      ["accept-edits", host, true],
      ["auto", host, false],
      ["ask", { ...host, source: "user" }, false],
    ] as const) {
      const { run, ask } = await openedWithOptions(choices, mode);
      const input = { name: "Review", check: "exit 1" };
      const answer = ask(create, input, {
        signal: new AbortController().signal,
        toolUseID: "call",
        requestId: "r",
        mcpServer,
      });
      expect(run.events.some((e) => e.type === "request")).toBe(!through);
      if (!through) run.session.answer("call", { kind: "approval", choice: "deny" });
      expect(await answer).toMatchObject({ behavior: through ? "allow" : "deny" });
    }
  });

  test.each(["browser_open", "browser_act", "pull_request_merge", "pull_request_watch"])(
    "%s asks the person itself, so Claude Code does not ask as well",
    async (name) => {
      const { asksPerson } = catalogueOf(firstTools());
      for (const mode of ["ask", "accept-edits"] as const) {
        const { run, ask } = await openedWithOptions({ tools: { ...tools, asksPerson } }, mode);
        const answer = ask(
          "mcp__whaleshark__" + name,
          {},
          {
            signal: new AbortController().signal,
            toolUseID: "call",
            requestId: "r",
            mcpServer: host,
          },
        );
        expect(run.events.filter((e) => e.type === "request")).toEqual([]);
        expect(await answer).toMatchObject({ behavior: "allow" });
      }
    },
  );

  test("in ask, only the dynamic server's pre-allowed tool goes without a request", async () => {
    const { run, ask } = await openedWithOptions({ tools });
    const rows = [
      [show, host, true],
      [show, { ...host, source: "user" }, false],
      [show, { ...host, source: "project" }, false],
      [show, { ...host, source: "local" }, false],
      [show, { ...host, source: "managed" }, false],
      [show, { ...host, source: "plugin" }, false],
      [show, { ...host, source: "sdk" }, false],
      [show, { ...host, source: "unknown" }, false],
      [show, { ...host, name: "other" }, false],
      [show, undefined, false],
      ["mcp__whaleshark__test_turn_wait", host, false],
      ["mcp__other__show_message", host, false],
      ["show_message", host, false],
    ] as const;
    for (const [index, [name, mcpServer, allowed]] of rows.entries()) {
      const call = `call${index}`;
      const input = { text: "example" };
      const answer = ask(name, input, {
        signal: new AbortController().signal,
        toolUseID: call,
        requestId: `r${index}`,
        ...(mcpServer && { mcpServer }),
      });
      const requests = run.events.filter((e) => e.type === "request" && e.key === call);
      expect(requests, `${name} from ${JSON.stringify(mcpServer)}`).toHaveLength(allowed ? 0 : 1);
      if (!allowed) run.session.answer(call, { kind: "approval", choice: "deny" });
      expect(await answer).toMatchObject(
        allowed ? { behavior: "allow", updatedInput: input } : { behavior: "deny" },
      );
    }
  });
});

test("an unknown progress message stays in the raw log and close ends the background item synchronously", async () => {
  const run = await openSession("full-access");
  expect(await turn(run, "task-open")).toMatchObject({ outcome: "done" });
  expect(run.raw.join("\n")).toContain('"task_id":"orphan-progress"');
  const items = () =>
    run.events.filter((event) => event.type === "item-added" || event.type === "item-changed");
  expect(items()).toMatchObject([
    { content: { kind: "subagent", progress: null, status: "running" } },
  ]);
  const closing = run.session.close();
  expect(items().at(-1)).toMatchObject({ content: { kind: "subagent", status: "stopped" } });
  await closing;
});
