import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterSession, BackgroundWork } from "./adapter.ts";
import { ClaudeCodeBackground } from "./claude-code-background.ts";
import { claudeCodeAdapter, claudeCodeId } from "./claude-code.ts";
import { backgroundEndedText, backgroundStartedText } from "./claude-code-stand-in-scripts.ts";
import { plainText } from "./clean-text.ts";
import {
  connect,
  entityData,
  start,
  startSession,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import { TestClock } from "./test-sessions.ts";
import { standIn, standInVersion } from "./test-setups.ts";

describe("the list", () => {
  function setup(commands: Record<string, string> = {}) {
    const clock = new TestClock();
    const lists: (readonly BackgroundWork[])[] = [];
    const background = new ClaudeCodeBackground({
      report: (works) => lists.push(works),
      clean: plainText,
      clock,
      command: (tool) => commands[tool],
      subagent: (task) => (task === "agent" ? "subagent/1" : undefined),
    });
    const send = (subtype: string, fields: Record<string, unknown>) =>
      background.message({ subtype, ...fields });
    const list = (...tasks: Record<string, unknown>[]) =>
      send("background_tasks_changed", { tasks });
    return { background, clock, lists, send, list, last: () => lists.at(-1) };
  }
  const shell = { task_id: "shell", task_type: "local_bash", description: "Run the tests" };

  test("a command shows what it runs once Claude Code names its call, and how it ended", () => {
    const { list, send, last, clock } = setup({ call: "npm test" });
    const since = clock.now();
    list({ ...shell, start_time: since - 5 });
    expect(last()).toEqual([
      { key: "background/1", kind: "command", text: "Run the tests", since: since - 5 },
    ]);
    send("task_started", { task_id: "shell", tool_use_id: "call", is_backgrounded: true });
    expect(last()).toMatchObject([{ key: "background/1", text: "npm test" }]);
    clock.advance(1000);
    send("task_notification", { task_id: "shell", status: "failed" });
    list();
    expect(last()).toMatchObject([
      { key: "background/1", text: "npm test", end: { at: since + 1000, how: "failed" } },
    ]);
  });

  test("a subagent has its item, others are named as Claude Code names them, and ambient ones are left out", () => {
    const { list, last } = setup();
    list(
      { task_id: "agent", task_type: "local_agent", description: "Review" },
      { task_id: "watch", task_type: "monitor", description: "Watch the log" },
      { task_id: "quiet", task_type: "monitor", description: "Updates", ambient: true },
      { task_id: "", task_type: "local_bash", description: "No id" },
      { task_id: "bare", task_type: "local_bash" },
    );
    expect(last()).toMatchObject([
      { kind: "subagent", text: "Review", subagent: "subagent/1" },
      { kind: "other", text: "Watch the log" },
      { kind: "command", text: "A command" },
    ]);
  });

  test("one that is no longer listed without a word is stopped, and a second run is a new entry", () => {
    const { list, last } = setup();
    list(shell);
    list();
    expect(last()).toMatchObject([{ key: "background/1", end: { how: "stopped" } }]);
    list(shell);
    const works = last() ?? [];
    expect(works.map(({ key, end }) => [key, end?.how])).toEqual([
      ["background/1", "stopped"],
      ["background/2", undefined],
    ]);
  });

  test("the same list says nothing, and only the few that ended last stay", () => {
    const { list, lists, last } = setup();
    list(shell);
    list(shell);
    expect(lists).toHaveLength(1);
    for (let at = 0; at < 20; at++) {
      list({ ...shell, task_id: `shell-${at}` });
      list();
    }
    expect(last()).toHaveLength(8);
  });

  test("the first command stays first when it finishes after eight others", () => {
    const { list, send, last } = setup();
    list(shell);
    for (let i = 0; i < 8; i++) {
      list(shell, { ...shell, task_id: String(i) });
      list(shell);
    }
    send("task_notification", { task_id: "shell", status: "completed" });
    list();
    expect(last()).toHaveLength(8);
    expect(last()?.[0]).toMatchObject({ key: "background/1", end: { how: "done" } });
    expect(last()?.[1]?.key).toBe("background/3");
  });

  test("commands removed together are kept in order of completion notifications", () => {
    const { list, send, last, background } = setup();
    const tasks = Array.from("ABCDEFGHI", (task_id) => ({
      ...shell,
      task_id,
      description: task_id,
    }));
    list(...tasks);
    for (const task_id of "BCDEFGHIA") send("task_notification", { task_id, status: "completed" });
    list();
    expect(last()?.map((work) => work.text)).toEqual(Array.from("ACDEFGHI"));
    expect(background.takeLastEnded()).toMatchObject({ text: "A", end: { how: "done" } });
  });

  test("a completion survives a list that still includes the command", () => {
    const { list, send, last } = setup();
    list(shell);
    send("task_notification", { task_id: "shell", status: "completed" });
    list(shell, { ...shell, task_id: "other" });
    list({ ...shell, task_id: "other" });
    expect(last()?.[0]?.end?.how).toBe("done");
  });

  test("Stop cannot succeed while a task beyond the display limit keeps running", async () => {
    const { background, list, last, clock } = setup();
    const tasks = Array.from({ length: 25 }, (_, i) => ({ task_id: String(i) }));
    list(...tasks);
    expect(last()).toHaveLength(24);
    const request = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);
    const stopped = background.stopAll(request, 1000);
    list({ task_id: "24" });
    clock.advance(1000);
    expect(await stopped).toBe(false);
    expect(request).toHaveBeenCalledTimes(25);
    expect(request).toHaveBeenCalledWith("24");
  });

  test.each(["before", "after"])(
    "Stop keeps waiting when Claude rejects a request %s removing the completed task",
    async (when) => {
      const { background, list, send } = setup();
      const other = { task_id: "other" };
      list(shell, other);
      const stopped = background.stopAll(async (id) => {
        await setImmediate();
        if (id === "shell") throw new Error("Already ended");
      }, 1000);
      if (when === "after") list(other);
      else send("task_updated", { task_id: "shell", patch: { status: "completed" } });
      await setImmediate();
      list();
      expect(await stopped).toBe(true);
    },
  );

  test("an agent works in the background when its parent does", () => {
    const { background, list, send } = setup();
    list({ task_id: "agent", task_type: "local_agent", description: "Review" });
    send("task_started", { task_id: "inner", parent_task_id: "agent" });
    send("task_started", { task_id: "loop", parent_task_id: "loop" });
    expect(["agent", "inner", "loop", "other"].map((id) => background.has(id))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});

describe("after Stop", () => {
  useSessionServers();

  test("a slow turn survives when the previous background command keeps running", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, claudeCodeId);
    await client.client.call("sessions.send", { session, text: "background-keeps" });
    await vi.waitFor(
      async () => expect((await entityData(client, "session", session)).background).toHaveLength(1),
      { timeout: 15000 },
    );
    await client.client.call("sessions.stop", { session });
    expect(await turn(client, session, "after-stop")).toBe("done");
  }, 60000);
});

describe("with the program", () => {
  vi.setConfig({ testTimeout: 60_000 });
  const wait = { timeout: 20_000 };
  let root: string;
  let session: AdapterSession;
  let events: AdapterEvent[];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "ws-claude-background-"));
    const folder = join(root, "project");
    mkdirSync(folder);
    events = [];
    session = await claudeCodeAdapter({ locate: () => standIn(standInVersion) }).open({
      clean: plainText,
      sessionId: "s1",
      folder,
      mode: "ask",
      model: null,
      thinkingLevel: null,
      trusted: true,
      reference: undefined,
      report: (event) => events.push(event),
      drop: (reason) => {
        throw new Error(reason);
      },
      rawLog: () => {},
      log: () => {},
      env: { PATH: process.env.PATH ?? "", HOME: root },
      processes: { add: () => {}, remove: () => {} },
    });
  });

  afterEach(async () => {
    await session.close();
    rmSync(root, { recursive: true, force: true });
  });

  const of = <Type extends AdapterEvent["type"]>(type: Type) =>
    events.filter((event): event is Extract<AdapterEvent, { type: Type }> => event.type === type);
  const until = (type: AdapterEvent["type"], times: number) =>
    vi.waitFor(() => expect(of(type).length).toBeGreaterThanOrEqual(times), wait);
  const works = () => of("background").at(-1)?.works ?? [];
  const said = () =>
    of("item-changed").flatMap(({ content }) =>
      content.kind === "agent" && !content.streaming ? [content.text] : [],
    );

  test("a command ends between turns, and the turn that Claude Code begins says why", async () => {
    await session.startTurn("background", []);
    await until("turn-ended", 1);
    expect(works()).toMatchObject([{ kind: "command", text: "sleep 300" }]);
    expect(works()[0]).not.toHaveProperty("end");
    await until("turn-ended", 2);
    expect(of("turn-started")).toMatchObject([
      { after: { text: "sleep 300", end: { how: "done" } } },
    ]);
    expect(of("turn-ended")).toEqual([
      { type: "turn-ended", outcome: "done" },
      { type: "turn-ended", outcome: "done", own: true },
    ]);
    expect(said()).toEqual([backgroundStartedText, backgroundEndedText]);
  });

  test("a command that ends in the turn begins no turn", async () => {
    await session.startTurn("background-in-turn", []);
    await until("turn-ended", 1);
    expect(works()).toMatchObject([{ end: { how: "done" } }]);
    await session.startTurn("text", []);
    await until("turn-ended", 2);
    expect(of("turn-started")).toEqual([]);
  });

  test("a message that meets a turn of Claude Code's own is not ended by that turn", async () => {
    await session.startTurn("background", []);
    await until("turn-started", 1);
    await session.startTurn("text", []);
    await until("turn-ended", 2);
    expect(of("turn-ended").every((event) => !event.own)).toBe(true);
    expect(said().length).toBeGreaterThan(2);
    expect(said()[1]).toBe(backgroundEndedText);
  });

  test("a stop ends the turn and what runs in the background", async () => {
    await session.startTurn("background-interrupt", []);
    await vi.waitFor(() => expect(works()).toHaveLength(1), wait);
    session.interrupt();
    await until("turn-ended", 1);
    await vi.waitFor(() => expect(works()).toMatchObject([{ end: { how: "stopped" } }]), wait);
    expect(of("turn-ended")).toMatchObject([{ outcome: "interrupted" }]);
    expect(of("exited")).toEqual([]);
  });

  test("Claude Code is closed when it goes on in the background after a stop", async () => {
    await session.startTurn("background-keeps", []);
    await vi.waitFor(() => expect(works()).toHaveLength(1), wait);
    session.interrupt();
    await until("exited", 1);
    expect(of("turn-ended")).toMatchObject([{ outcome: "interrupted" }]);
  });

  test("one is stopped alone, and nothing begins for it", async () => {
    await session.startTurn("background-long", []);
    await until("turn-ended", 1);
    await session.startTurn("background-long", []);
    await until("turn-ended", 2);
    const [first, second] = works();
    expect(await session.stopBackground?.(first?.key ?? "")).toEqual({ outcome: "stopped" });
    expect(works()).toMatchObject([
      { key: first?.key, end: { how: "stopped" } },
      { key: second?.key },
    ]);
    expect(works()[1]).not.toHaveProperty("end");
    expect(await session.stopBackground?.(first?.key ?? "")).toMatchObject({ outcome: "failed" });
    expect(of("turn-started")).toEqual([]);
  });

  test("a subagent in the background asks after the turn, and the next turn leaves it open", async () => {
    await session.startTurn("background-ask", []);
    await until("request", 1);
    expect(of("turn-ended")).toHaveLength(1);
    expect(of("request")).toMatchObject([{ background: true, details: { kind: "approval" } }]);
    await session.startTurn("text", []);
    await until("turn-ended", 2);
    expect(of("request-withdrawn")).toEqual([]);
  });
});
