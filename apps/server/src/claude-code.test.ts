import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Answer, PermissionMode } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterOpenOptions, AdapterSession } from "./adapter.ts";
import {
  claudeCodeAdapter,
  installedClaudeCode,
  readSignedIn,
  StreamBatch,
} from "./claude-code.ts";
import { modeErrorText, startupError } from "./claude-code-stand-in-scripts.ts";
import { entryText, maxEntryTextBytes } from "./raw-log.ts";
import { standIn, standInVersion } from "./test-setups.ts";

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

describe("installedClaudeCode", () => {
  test("a program on the PATH is found", () => {
    const path = install(onPath);
    expect(installedClaudeCode({ PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program only in ~/.local/bin is found, though the PATH does not hold it", () => {
    const path = install(native);
    expect(installedClaudeCode({ PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
    expect(installedClaudeCode({ HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program in neither place is not found", () => {
    expect(installedClaudeCode({ PATH: onPath, HOME: home })).toBeUndefined();
  });

  test("a program on the PATH comes before one in ~/.local/bin", () => {
    install(native);
    const path = install(onPath);
    expect(installedClaudeCode({ PATH: onPath, HOME: home })?.command).toBe(path);
  });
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

  test("a project that is not trusted is opened, after the program is looked for", async () => {
    const located: string[] = [];
    const adapter = claudeCodeAdapter({
      locate: () => {
        located.push("located");
        return undefined;
      },
    });
    const options = {
      sessionId: "s1",
      folder: root,
      mode: "full-access",
      trusted: false,
      env: { PATH: onPath },
    } as unknown as AdapterOpenOptions;
    await expect(adapter.open(options)).rejects.toThrow("Claude Code is not installed");
    expect(located).toEqual(["located"]);
  });
});

interface Opened {
  session: AdapterSession;
  events: AdapterEvent[];
  logs: string[];
  drops: string[];
}

const opened: AdapterSession[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((session) => session.close()));
});

async function openSession(
  mode: PermissionMode,
  trusted = true,
  usageSoFar?: AdapterOpenOptions["usageSoFar"],
): Promise<Opened> {
  const project = join(root, "project");
  mkdirSync(project, { recursive: true });
  const events: AdapterEvent[] = [];
  const logs: string[] = [];
  const drops: string[] = [];
  const session = await claudeCodeAdapter({ locate: () => standIn(standInVersion) }).open({
    usageSoFar,
    sessionId: "s1",
    folder: project,
    mode,
    model: null,
    thinkingLevel: null,
    trusted,
    reference: undefined,
    report: (event) => events.push(event),
    drop: (reason) => drops.push(reason),
    rawLog: () => {},
    log: (line) => logs.push(line),
    env: { PATH: process.env.PATH ?? "", HOME: home },
    processes: { add: () => {}, remove: () => {} },
  });
  opened.push(session);
  return { session, events, logs, drops };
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

describe("a session in each mode", () => {
  test.each([
    ["ask", "default"],
    ["accept-edits", "acceptEdits"],
    ["auto", "auto"],
    ["full-access", "bypassPermissions"],
  ] as const)(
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

  test("a project that is not trusted runs with the user's setting source only", async () => {
    const run = await openSession("ask", false);
    await turn(run, "mode");
    expect(texts(run.events)[0]).toContain("sources: user\n");
    expect(run.logs.join("\n")).toContain("with the setting sources user\n".trim());
  });
});

describe("prompts", () => {
  test("a prompt becomes a request keyed by its tool call, and allowing it runs the tool", async () => {
    const run = await openSession("ask");
    const since = run.events.length;
    await run.session.startTurn("ask", []);
    const [first] = await request(run);
    expect(first?.key).toMatch(/^toolu_/);
    expect(first?.details).toMatchObject({
      kind: "approval",
      title: "Run a command",
      subject: { kind: "command", command: "echo ok" },
    });
    run.session.answer(first?.key as string, { kind: "approval", choice: "allow-once" });
    expect(await ended(run, since)).toEqual({ type: "turn-ended", outcome: "done" });
    expect([...tools(run.events).values()]).toMatchObject([{ status: "done" }]);
    expect(texts(run.events).at(-1)).toBe("The command ran.");
  });

  test("denying it declines the tool, with Claude Code's text as its output", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("ask", []);
    const [first] = await request(run);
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

  test("a prompt sent twice with the same tool call is reported once, and the second is refused to Claude Code", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("ask-duplicate", []);
    const [first] = await request(run);
    await vi.waitFor(
      () => expect(run.events.filter((e) => e.type === "request")).toHaveLength(1),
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

  test("a stop with a prompt open ends the turn as interrupted, withdraws nothing, and Claude Code gets no answer", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("ask", []);
    await request(run);
    run.session.interrupt();
    expect(await ended(run)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    expect(run.events.map((event) => event.type)).not.toContain("request-withdrawn");
    await turn(run, "history");
    expect(texts(run.events).at(-1)).toBe("Bash: cancelled");
  });

  test("a prompt Claude Code cancels is withdrawn, and the turn goes on", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("withdraw", []);
    const [first] = await request(run);
    await vi.waitFor(
      () =>
        expect(run.events).toContainEqual({ type: "request-withdrawn", key: first?.key as string }),
      wait,
    );
    expect(await ended(run)).toEqual({ type: "turn-ended", outcome: "done" });
    expect(texts(run.events).at(-1)).toBe("The question went away.");
  });

  test("an answer after the request was withdrawn does nothing, and never throws", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("withdraw", []);
    const [first] = await request(run);
    await ended(run);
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

  test("with no request open, for any key and answer", async () => {
    const run = await openSession("ask");
    for (const answer of answers) {
      expect(() => run.session.answer("nothing", answer)).not.toThrow();
      expect(() => run.session.answer("", answer)).not.toThrow();
    }
    expect(() =>
      run.session.answer(undefined as unknown as string, undefined as never),
    ).not.toThrow();
  });

  test("with a request open, for an answer of another kind or that does not fit, and again after it was answered", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("ask", []);
    const [first] = await request(run);
    const key = first?.key as string;
    expect(() => run.session.answer(key, { kind: "trust", trusted: true })).not.toThrow();
    await ended(run);
    expect([...tools(run.events).values()]).toMatchObject([{ status: "declined" }]);
    for (const answer of answers) expect(() => run.session.answer(key, answer)).not.toThrow();
  });

  test("after the session was closed or its process exited", async () => {
    const run = await openSession("ask");
    await turn(run, "exit");
    await vi.waitFor(() => expect(run.events.map((e) => e.type)).toContain("exited"), wait);
    for (const answer of answers) expect(() => run.session.answer("x", answer)).not.toThrow();
    await run.session.close();
    for (const answer of answers) expect(() => run.session.answer("x", answer)).not.toThrow();
  });

  test("with a request open when the session is closed, nothing is left waiting", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("ask", []);
    const [first] = await request(run);
    await run.session.close();
    expect(() =>
      run.session.answer(first?.key as string, { kind: "approval", choice: "allow-once" }),
    ).not.toThrow();
  });
});

describe("switching the mode", () => {
  test("a switch during a turn is taken, the turn goes on, and the next turn runs in the new mode", async () => {
    const run = await openSession("ask");
    await run.session.startTurn("slow", []);
    await vi.waitFor(() => expect(texts(run.events)).toHaveLength(1), wait);
    expect(await run.session.setMode("accept-edits")).toEqual({ outcome: "switched" });
    expect(run.events.map((event) => event.type)).not.toContain("turn-ended");
    run.session.interrupt();
    await ended(run);
    await turn(run, "mode");
    expect(texts(run.events).at(-1)).toContain("now: acceptEdits");
    expect(run.drops).toEqual([]);
  });

  test("a switch to full access is taken, because bypassing is allowed from the start", async () => {
    const run = await openSession("ask");
    expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
    await turn(run, "mode");
    expect(texts(run.events).at(-1)).toContain("now: bypassPermissions");
    expect(run.events.map((event) => event.type)).not.toContain("mode-refused");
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
    .filter((type) => type !== "reference" && type !== "exited");
}

describe("a mode Claude Code will not run in", () => {
  test("narrows the mode, fails the turn with the same text at once, and discards the turn's own messages", async () => {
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
    });
    expect(withoutBookkeeping(run.events)).toEqual(["mode-refused", "turn-ended"]);
    expect(run.drops).toEqual([]);
  });

  test("a root that refuses bypassing narrows full access, before the failed turn", async () => {
    const run = await openSession("full-access");
    await turn(run, "startup");
    expect(withoutBookkeeping(run.events)).toEqual(["mode-refused", "turn-ended"]);
    expect(run.events[0]).toEqual({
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

describe("readSignedIn", () => {
  test("a boolean loggedIn is the answer", () => {
    expect(readSignedIn('{"loggedIn":true}')).toBe(true);
    expect(readSignedIn('{"loggedIn":false}')).toBe(false);
  });

  test.each(["{}", '{"loggedIn":"yes"}', '{"loggedIn":0}', "null", "[]", "not json"])(
    "%s is unknown",
    (output) => {
      expect(readSignedIn(output)).toBeUndefined();
    },
  );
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

test("a zeroed first result after a resume leaves the stored totals in place", async () => {
  const run = await openSession("full-access", true, {
    cost: 11n,
    models: new Map([
      [
        "first",
        { input: 10n, output: 4n, cacheRead: 10n, cacheWrite: 10n, reasoning: 3n, cost: 8n },
      ],
      [
        "second",
        { input: 10n, output: 5n, cacheRead: 0n, cacheWrite: 0n, reasoning: null, cost: 3n },
      ],
    ]),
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
