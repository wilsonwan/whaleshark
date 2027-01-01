import { randomUUID } from "node:crypto";
import { itemExamples, timelineItemSchema } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { SessionStore } from "../session-store.ts";
import { MethodError } from "../method-error.ts";
import {
  addParts,
  begin,
  launchPart,
  settle,
  setup as setupMissions,
} from "../missions/test-missions.ts";
import { everyMode } from "../test-sessions.ts";
import { agentClosedText, cancelledText, endCalls, stoppingText } from "./calls.ts";
import { encodedBytes, listed } from "./catalogue.ts";
import { catalogueOf, findMatches } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { sessionTools } from "./session-tools.ts";
import { setup, project } from "./test-session-tools.ts";
import { tick } from "./test-secrets.ts";

const catalogue = catalogueOf(firstTools());

test("only the person can delete an archived session", async () => {
  const { sessions, start, call, peer, data } = setup();
  const session = start();
  await sessions.archive({ session, archived: true });
  for (const name of ["sessions.delete", "session_delete"])
    expect(await call(name, { session })).toEqual({ unknownTool: name });
  expect(await call("session_update", { session, delete: true })).toHaveProperty("error");
  expect(data(session).archivedAt).not.toBeNull();
  peer.request(501, "sessions.delete", { session });
  await vi.waitFor(() =>
    expect(peer.sent).toContainEqual(expect.objectContaining({ id: 501, result: {} })),
  );
  expect(sessions.read({ sessions: [session] }).missing).toEqual([session]);
});

test("all session tools load through find_tools and have strict bounded schemas", () => {
  expect(sessionTools.map((tool) => tool.name)).toEqual([
    "agent_list",
    "computer_list",
    "project_list",
    "session_start",
    "session_list",
    "session_search",
    "session_read",
    "session_wait",
    "session_send",
    "session_stop",
    "session_update",
    "session_set_model",
    "session_queue",
    "session_unqueue",
    "session_answer",
    "session_propose_move",
    "session_move_to_worktree",
    "worktree_list",
  ]);
  for (const entry of sessionTools) {
    expect(entry).toMatchObject({
      area: "sessions",
      core: false,
      needsTurn: entry.name === "session_move_to_worktree" || entry.name === "session_propose_move",
      askFirst: [
        "session_start",
        "session_send",
        "session_stop",
        "session_update",
        "session_set_model",
        "session_unqueue",
        "session_answer",
        "session_move_to_worktree",
      ].includes(entry.name),
    });
    expect(findMatches(entry.name, sessionTools).names).toContain(entry.name);
    expect(encodedBytes(listed(entry).inputSchema)).toBeLessThanOrEqual(4096);
    expect(
      entry.input.safeParse({
        text: "ok",
        session: "a",
        query: "x",
        sessions: ["a"],
        caller: "fake",
      }).success,
    ).toBe(false);
    expect(listed(entry).inputSchema.additionalProperties).toBe(false);
  }
  const valid = (name: string, args: unknown) =>
    catalogue.entries.get(name)!.input.safeParse(args).success;
  expect(
    valid("session_start", {
      text: "🐋".repeat(20_000),
      title: "x".repeat(100),
      branch: "🐋".repeat(50),
      baseBranch: "x".repeat(255),
    }),
  ).toBe(true);
  for (const args of [
    { text: " " },
    { text: "x".repeat(20_001) },
    { title: " " },
    { title: "bad\ntitle" },
    { title: "x".repeat(101) },
    { branch: "🐋".repeat(50) + "x" },
    { branch: "x".repeat(201) },
    { baseBranch: "x".repeat(256) },
    { startedBy: "someone" },
  ]) {
    expect(valid("session_start", { text: "go", ...args })).toBe(false);
  }
  for (const sessions of [[], ["a", "a"], Array.from({ length: 9 }, (_, i) => String(i))])
    expect(valid("session_wait", { sessions })).toBe(false);
  for (const timeoutMs of [999, 60_001])
    expect(valid("session_wait", { sessions: ["a"], timeoutMs })).toBe(false);
  expect(valid("session_read", { session: "a", before: 0 })).toBe(false);
  expect(valid("session_read", { session: "a", before: 1 })).toBe(true);
  for (const itemChars of [199, 4001])
    expect(valid("session_read", { session: "a", itemChars })).toBe(false);
  for (const states of [[], ["bad"], Array(7).fill("done")])
    expect(valid("session_list", { states })).toBe(false);
  expect(valid("session_list", { offset: 2001 })).toBe(false);
  expect(valid("project_list", { offset: 10001 })).toBe(false);
  expect(valid("session_search", { query: "  " })).toBe(false);
  expect(valid("session_search", { query: "x".repeat(201) })).toBe(false);
});

describe("starting through the caller's token", () => {
  test("an already cancelled call never begins a start", async () => {
    const { call, caller, sessions, agent } = setup();
    expect(await call("session_start", { text: "go" }, caller, AbortSignal.abort())).toEqual({
      error: cancelledText,
    });
    await tick();
    expect(sessions.size).toBe(1);
    expect(agent.opened).toHaveLength(0);
    expect(sessions.conversation().starts.size).toBe(0);
  });

  test.each(["cancel", "revoke"])(
    "%s while checking a model ends the start before insertion",
    async (action) => {
      const { agent, sessions, caller, call, grant, tokens, logs, failed } = setup();
      const controller = new AbortController();
      let release!: () => void;
      agent.listing.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = call(
        "session_start",
        { text: "go", model: "large" },
        caller,
        controller.signal,
      );
      await tick();
      expect(agent.listings).toHaveLength(1);
      if (action === "cancel") controller.abort();
      else {
        const token = grant(caller);
        tokens.remove(token);
        endCalls(token, agentClosedText);
      }
      expect(await pending).toEqual({
        error: action === "cancel" ? cancelledText : agentClosedText,
      });
      release();
      await tick();
      expect(sessions.size).toBe(1);
      expect(agent.opened).toHaveLength(0);
      expect(failed).toEqual([]);
      expect(logs.filter((line) => line.includes("session_start"))).toEqual([
        expect.stringContaining(action === "cancel" ? "cancelled" : "agent_closed"),
      ]);
    },
  );

  test.each(["start", "worktree"])(
    "cancellation after %s keeps an idle session and logs its id",
    async (step) => {
      const { agent, sessions, caller, call, logs, data, failed } = setup();
      const controller = new AbortController();
      const start = sessions.start.bind(sessions);
      let child = "";
      vi.spyOn(sessions, "start").mockImplementationOnce((params) => {
        const started = start(params);
        child = started.session.id;
        if (step === "start") controller.abort();
        return started;
      });
      const presence = vi.spyOn(sessions, "inWorktree").mockImplementationOnce((_, work) => {
        controller.abort();
        return work();
      });
      expect(await call("session_start", { text: "go" }, caller, controller.signal)).toEqual({
        error: cancelledText,
      });
      await tick();
      expect(child).not.toBe("");
      expect(logs.filter((line) => line.includes("session_start"))).toEqual([
        expect.stringContaining("cancelled (" + child + ")"),
      ]);
      expect(presence).toHaveBeenCalledTimes(step === "start" ? 0 : 1);
      expect(data(child).state).toBe("idle");
      expect(sessions.fetch({ session: child }).items).toEqual([]);
      expect(agent.opened).toHaveLength(0);
      expect(failed).toEqual([]);
    },
  );

  test("the new row carries its launcher at insertion", async () => {
    const { db, launch, caller } = setup();
    db.exec(
      "CREATE TEMP TABLE starts (launcher TEXT); CREATE TEMP TRIGGER observe_start AFTER INSERT ON sessions BEGIN INSERT INTO starts VALUES (NEW.started_by); END;",
    );
    await launch();
    expect(db.prepare("SELECT launcher FROM starts").all()).toEqual([{ launcher: caller }]);
  });

  test("the machine cap is logged once with the configured limit", async () => {
    const { call, logs } = setup({ limit: 1 });
    await call("session_start", { text: "go" });
    expect(logs.filter((line) => line.includes("session_start"))).toEqual([
      expect.stringMatching(/too_many_sessions.*1 session/),
    ]);
  });

  test("deleting the starter leaves a session it started working independently", async () => {
    const { launch, caller, data, sessions } = setup();
    const {
      session: { id },
    } = await launch();
    await sessions.archive({ session: caller, archived: true });
    sessions.deleteArchived(caller);
    expect(data(id)).toMatchObject({ startedBy: null, state: "working" });
    expect(sessions.read({ sessions: [caller] }).missing).toEqual([caller]);
  });

  test("inherits the project, agent and ceiling but leaves model defaults alone and marks only the tool message", async () => {
    const { launch, agent, caller, data, sessions, logs } = setup();
    const child = await launch({ title: "  Review  " });
    const session = child.session.id;
    expect(child).toMatchObject({
      session: {
        project,
        agent: "test",
        title: "Review",
        mode: "accept-edits",
        state: "working",
        model: null,
        worktree: null,
      },
      sent: true,
    });
    expect(data(session)).toMatchObject({ startedBy: caller, model: null, thinkingLevel: null });
    expect(data(caller).startedBy).toBeNull();
    await tick();
    expect(agent.last().options).toMatchObject({
      folder: "/srv/api",
      mode: "accept-edits",
      model: null,
      thinkingLevel: null,
    });
    expect(agent.last().turns).toEqual(["Build it"]);
    agent.report({ type: "turn-ended", outcome: "done" });
    sessions.send({ session, text: "from a person" });
    const items = sessions.fetch({ session }).items;
    expect(items[0]).toMatchObject({ kind: "user", from: { session: caller } });
    expect(items[1]).not.toHaveProperty("from");
    await sessions.setMode({ session: caller, mode: "ask" });
    expect(data(session).mode).toBe("accept-edits");
    expect(logs.filter((line) => line.includes("session_start"))).toEqual([
      expect.stringContaining(session),
    ]);
    expect(logs.join(" ")).not.toMatch(/Review|Build it/);
  });

  test("an omitted title follows the first message without marking it as a user rename", async () => {
    const { launch, db } = setup();
    const { session } = await launch({ text: "  Review   the\nchanges " });
    expect(session).toMatchObject({ title: "Review the changes" });
    expect(
      db.prepare("SELECT title_by_user FROM sessions WHERE id = ?").get(session.id)?.title_by_user,
    ).toBe(0);
  });

  test("chooses the nearest offered lower mode, honours an explicit mode and refuses either way above the ceiling", async () => {
    const { launch, call, sessions, caller, data } = setup();
    expect((await launch({ agent: "limited" })).session.mode).toBe("ask");
    expect((await launch({ mode: "ask" })).session.mode).toBe("ask");
    expect((await launch({ mode: "accept-edits" })).session.mode).toBe("accept-edits");
    const size = sessions.size;
    expect(
      await call("session_start", { text: "go", agent: "limited", mode: "accept-edits" }),
    ).toEqual({ error: expect.stringMatching(/^mode_unavailable: .*: ask\.$/) });
    expect(await call("session_start", { text: "go", agent: "high" })).toEqual({
      error: expect.stringMatching(/^not_allowed: /),
    });
    await sessions.setMode({ session: caller, mode: "ask" });
    expect(await call("session_start", { text: "go", mode: "full-access" })).toEqual({
      error:
        "not_allowed: A session you start cannot have a higher permission mode than yours (ask)",
    });
    expect(sessions.size).toBe(size);
    expect(data(caller).mode).toBe("ask");
  });

  test("uses the project's trust and asks a person before opening the selected agent", async () => {
    const { launch, data, result, limited } = setup();
    const {
      session: { id },
    } = await launch({ agent: "limited", project: "other", model: "large", thinkingLevel: "low" });
    await vi.waitFor(() =>
      expect(data(id)).toMatchObject({
        project: "other",
        model: "large",
        thinkingLevel: "low",
        state: "needs-you",
        request: { kind: "trust" },
      }),
    );
    expect(limited.opened).toHaveLength(0);
    const read = await result<{ items: unknown[] }>("session_read", { session: id });
    expect(read.items.at(-1)).toEqual({
      seq: 2,
      kind: "request",
      request: "trust",
      status: "open",
    });
    expect(JSON.stringify(read)).not.toContain("/srv/other");
  });

  test("checks the start and model errors before making a session, including the shared cap", async () => {
    const { call, sessions, launch } = setup({ limit: 2 });
    for (const [input, code] of [
      [{ project: "unknown" }, "not_found"],
      [{ agent: "unknown" }, "unknown_agent"],
      [{ agent: "missing" }, "agent_unavailable"],
      [{ thinkingLevel: "high" }, "invalid_input"],
      [{ model: "unavailable" }, "model_unavailable"],
      [{ model: "large", thinkingLevel: "unknown" }, "model_unavailable"],
      [{ branch: "x" }, "invalid_input"],
      [{ baseBranch: "x", worktree: false }, "invalid_input"],
    ] as const) {
      expect(
        await call("session_start", { text: "private text", title: "private title", ...input }),
      ).toEqual({ error: expect.stringMatching(new RegExp("^" + code + ": ")) });
    }
    expect(sessions.size).toBe(1);
    await launch();
    expect(await call("session_start", { text: "go" })).toEqual({
      error: expect.stringMatching(/^too_many_sessions: /),
    });
    expect(sessions.size).toBe(2);
  });

  test("logs a single refusal code per failed start without the input", async () => {
    const { call, logs, caller } = setup();
    for (const [input, expected] of [
      [{ caller }, "invalid_params"],
      [{ mode: "full-access" }, "not_allowed"],
      [{ agent: "missing" }, "agent_unavailable"],
    ] as const) {
      const from = logs.length;
      await call("session_start", { title: "Private title", text: "Private message", ...input });
      const lines = logs.slice(from).filter((line) => line.includes("session_start"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(caller);
      expect(lines[0]).toMatch(new RegExp(": " + expected + "$"));
      expect(lines[0]).not.toContain("Private");
    }
  });

  test("a Git failure explains a worktree start without the branch", async () => {
    const { sessions, call } = setup();
    vi.spyOn(sessions, "start").mockImplementationOnce(() => {
      throw new MethodError("git_failed", "Git could not update refs/heads/folder/private");
    });
    const result = await call("session_start", { text: "go" });
    expect(result).toEqual({ error: expect.stringMatching(/^git_failed: /) });
    expect(JSON.stringify(result)).not.toContain("folder/private");
  });

  test("keeps the user's session and reports an unsuccessful first send", async () => {
    const { sessions, launch, data } = setup();
    vi.spyOn(sessions, "send").mockImplementationOnce(() => {
      throw new MethodError("worktree_missing", "The worktree is missing: /tmp/private");
    });
    const child = await launch({ title: "Keep me" });
    expect(child).toMatchObject({
      sent: false,
      code: "worktree_missing",
      message:
        "Whaleshark can’t find this session’s worktree. Check its folder or start a new session.",
    });
    expect(data(child.session.id)).toMatchObject({ title: "Keep me", state: "idle" });
  });

  test("accepts a full message and title without logging either or returning the message", async () => {
    const { launch, logs, sessions } = setup();
    const text = "🐋".repeat(20000);
    const title = "🦈".repeat(100);
    const started = await launch({ text, title });
    expect(started.session).toMatchObject({ title });
    expect(JSON.stringify(started)).not.toContain("🐋");
    expect(sessions.fetch({ session: started.session.id }).items[0]).toMatchObject({ text });
    expect(logs.join(" ")).not.toMatch(/🐋|🦈/u);
  });

  test("forgets a caller's starts at restart and drops old counts as other sessions start", async () => {
    const { db, launch, caller, clock, sessions, start } = setup();
    for (let index = 0; index < 10; index++) await launch();
    clock.advance(3_600_000);
    await launch({}, start());
    expect(sessions.conversation().starts.has(caller)).toBe(false);
    for (let index = 0; index < 10; index++) await launch();
    const again = setup({ db });
    expect((await again.launch({}, caller)).sent).toBe(true);
  });

  test("simultaneous starts share the caller's remaining place", async () => {
    const { call, launch, sessions } = setup();
    for (let i = 0; i < 9; i++) await launch();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => call("session_start", { text: "go" })),
    );
    expect(results.filter((value) => "text" in value)).toHaveLength(1);
    expect(
      results.filter((value) => "error" in value && value.error.startsWith("limit_reached: ")),
    ).toHaveLength(3);
    expect(sessions.size).toBe(11);
  });

  test("the fourth generation starts and cannot start a fifth, even after a reload", async () => {
    const { caller, launch, db } = setup();
    let id = caller;
    for (let depth = 1; depth <= 4; depth++) id = (await launch({}, id)).session.id;
    const reloaded = setup({ db });
    expect(await reloaded.call("session_start", { text: "go" }, id)).toEqual({
      error: expect.stringMatching(/^limit_reached: .*4 levels/),
    });
    expect(reloaded.logs.join(" ")).toContain("4 levels");
  });

  test("the rolling hour counts failed starts, belongs to one caller and frees exactly one place", async () => {
    const { call, launch, start, clock, logs } = setup();
    const attempt = () => call("session_start", { text: "go", agent: "missing" });
    for (let i = 0; i < 10; i++) {
      expect(await attempt()).toEqual({ error: expect.stringMatching(/^agent_unavailable: /) });
      clock.advance(1);
    }
    expect(await attempt()).toEqual({
      error: expect.stringMatching(/^limit_reached: .*10 sessions/),
    });
    expect((await launch({}, start())).sent).toBe(true);
    clock.advance(3_600_000 - 11);
    expect(await attempt()).toEqual({ error: expect.stringMatching(/^limit_reached: /) });
    clock.advance(1);
    expect((await launch()).sent).toBe(true);
    expect(await attempt()).toEqual({ error: expect.stringMatching(/^limit_reached: /) });
    expect(logs.join(" ")).toContain("10 sessions");
  });
});

test("agent_list checks the destination folder for agents and models", async () => {
  const { peer, call, result } = setup();
  for (const [folder, agent] of [
    [project, "limited"],
    ["other", "test"],
  ] as const) {
    const id = peer.sent.length;
    peer.request(id, "projects.setChoices", {
      project: folder,
      agentOverride: { agent, enabled: false },
    });
    await vi.waitFor(() => expect(peer.sent.at(-1)).toMatchObject({ id, result: {} }));
  }
  const ids = async (input: object) =>
    (await result<{ agents: { id: string }[] }>("agent_list", input)).agents.map((a) => a.id);
  expect(await ids({})).toEqual(["test", "high", "missing"]);
  expect(await ids({ project: "other" })).toEqual(["limited", "high", "missing"]);
  expect(await result("agent_list", { project: "other", agent: "limited" })).toHaveProperty(
    "models",
  );
  expect(await call("agent_list", { project: "other", agent: "test" })).toEqual({
    error: expect.stringMatching(/^agent_unavailable: .*folder/),
  });
  expect(await call("agent_list", { project: "unknown" })).toEqual({
    error: expect.stringMatching(/^not_found:/),
  });
});

test("lists agents and uses the model cache, timeout and errors", async () => {
  const { agent, result, call, clock, limited } = setup();
  expect(await result("agent_list", {})).toMatchObject({
    agents: [
      {
        id: "test",
        state: "ready",
        permissionModes: everyMode,
        capabilities: { models: true },
        tools: false,
      },
      { id: "limited" },
      { id: "high" },
      { id: "missing", state: "missing", message: "Install it" },
    ],
  });
  expect(await result("agent_list", { agent: "test" })).toEqual({
    models: [
      { id: "small", name: "Small", default: false, thinkingLevels: [] },
      { id: "large", name: "Large", default: true, thinkingLevels: ["low", "high"] },
    ],
    omitted: 0,
  });
  await result("agent_list", { agent: "test" });
  expect(agent.listings).toHaveLength(1);
  for (const [id, code] of [
    ["unknown", "unknown_agent"],
    ["high", "unsupported"],
    ["missing", "agent_unavailable"],
  ]) {
    expect(await call("agent_list", { agent: id })).toEqual({
      error: expect.stringMatching(new RegExp("^" + code + ": ")),
    });
  }
  limited.listing.hold = new Promise(() => {});
  const pending = call("agent_list", { agent: "limited" });
  await tick();
  clock.advance(30_000);
  expect(await pending).toEqual({ error: expect.stringMatching(/^timed_out: /) });
});

test("fits long agent names and reports any adapters that cannot fit even after shortening", async () => {
  const { result } = setup({ extraAgents: 2 });
  const full = await result<{ agents: { name: string }[] }>("agent_list", {});
  expect(full.agents).toHaveLength(6);
  expect(full.agents.at(-1)?.name).toMatch(/^🐋+…$/u);
  const many = setup({ extraAgents: 60 });
  const page = await many.result<{ agents: unknown[]; omitted: number }>("agent_list", {});
  expect(page.agents.length).toBeGreaterThan(0);
  expect(page.omitted).toBe(64 - page.agents.length);
});

test("long models and projects fill a page by encoded bytes", async () => {
  const { result, agent } = setup({ projects: 30 });
  agent.listing.models = Array.from({ length: 100 }, (_, i) => ({
    ...agent.listing.models[0]!,
    id: "m" + i,
    name: "🐋".repeat(200),
  }));
  const models = await result<{ models: unknown[]; omitted: number }>("agent_list", {
    agent: "test",
  });
  expect(models.models.length).toBeGreaterThan(0);
  expect(models.omitted).toBe(100 - models.models.length);
  expect(models.omitted).toBeGreaterThan(0);
  const ids: string[] = [];
  let offset: number | null = 0;
  do {
    const page: {
      projects: { id: string; path: string; pathCut?: boolean }[];
      next: number | null;
    } = await result("project_list", { offset });
    for (const row of page.projects) {
      if (row.pathCut) expect(Array.from(row.path)).toHaveLength(200);
      ids.push(row.id);
    }
    offset = page.next;
  } while (offset !== null);
  expect(new Set(ids).size).toBe(32);
  expect(ids.indexOf("other")).toBeLessThan(ids.indexOf(project));
});

type ReadPage = {
  session: { id: string; unread: boolean };
  items: { seq: number; kind: string; text?: string }[];
  skipped: number;
  older: boolean;
  next?: number;
};
type SearchPage = { sessions: { id: string; archivedAt: number | null }[]; next: string | null };

describe("reading other sessions", () => {
  test("a cursor must use the canonical encoding of its position", async () => {
    const { call } = setup();
    expect(
      await call("session_search", { query: "API", cursor: Buffer.from("0").toString("base64") }),
    ).toEqual({ error: expect.stringMatching(/^invalid_input: /) });
  });

  test.each([
    ["session_read", { session: "/tmp/private" }, "not_found"],
    ["session_wait", { sessions: ["/tmp/private"] }, "not_found"],
    ["session_start", { text: "go", model: "/tmp/private" }, "model_unavailable"],
    ["agent_list", { agent: "private" }, "unknown_agent"],
  ] as const)("%s explains a missing value without quoting it", async (name, input, code) => {
    const { call } = setup();
    const answer = await call(name, input);
    expect(answer).toEqual({ error: expect.stringMatching(new RegExp("^" + code + ": ")) });
    expect(JSON.stringify(answer)).not.toContain("private");
  });

  test("lists active sessions by activity, filters by the token's launcher, and searches titles and projects across archives", async () => {
    const { caller, result, call, launch, sessions, clock, start, data } = setup();
    const archived = start();
    sessions.rename({ session: archived, title: "Fix the bug" });
    await sessions.archive({ session: archived, archived: true });
    clock.advance(1);
    const child = (await launch({ title: "FIX it" })).session.id;
    clock.advance(1);
    const newest = start();
    sessions.markUnread({ session: child });
    sessions.pin({ session: child, pinned: true });
    expect(await result("session_list", {})).toMatchObject({
      sessions: [
        { id: newest },
        { id: child, startedBy: caller, unread: true, pinned: true },
        { id: caller, self: true },
      ],
      total: 3,
      next: null,
    });
    expect(
      await result("session_list", { startedByMe: true, states: ["working"], project }),
    ).toMatchObject({ total: 1, sessions: [{ id: child }] });
    expect(await result("session_list", { states: ["idle"], offset: 1 })).toMatchObject({
      total: 2,
      sessions: [{ id: caller }],
    });
    expect(await result("session_list", { project: "other" })).toMatchObject({ total: 0 });
    expect(await result("session_search", { query: "fix api" })).toMatchObject({
      sessions: [
        { id: child, archivedAt: null },
        { id: archived, archivedAt: expect.any(Number) },
      ],
      next: null,
    });
    expect(await result("session_search", { query: "Build" })).toEqual({
      sessions: [],
      next: null,
    });
    expect(await result("session_read", { session: archived })).toMatchObject({
      session: { id: archived, archivedAt: expect.any(Number) },
    });
    expect(await result("session_read", { session: caller })).toMatchObject({
      session: { self: true },
    });
    expect(await result("session_read", { session: child })).toMatchObject({
      session: { unread: true, hold: null, queue: 0 },
      items: [{ from: { session: caller } }],
    });
    expect(data(child).unread).toBe(true);
    expect(await call("session_search", { query: "api", cursor: "invalid" })).toEqual({
      error: expect.stringMatching(/^invalid_input: /),
    });
    expect(await call("session_read", { session: "missing" })).toEqual({
      error: expect.stringMatching(/^not_found: /),
    });
    expect(await call("session_list", { project: "missing" })).toEqual({
      error: expect.stringMatching(/^not_found: /),
    });
  });

  test("returns at most twenty compact matches and no cursor after the last one", async () => {
    const { start, result } = setup();
    for (let index = 0; index < 19; index++) start();
    const search = (cursor?: string) =>
      result<SearchPage>("session_search", { query: "API", cursor });
    expect((await search()).next).toBeNull();
    start();
    const page = await search();
    expect(page.sessions).toHaveLength(20);
    const end = await search(page.next!);
    expect(end.sessions).toHaveLength(1);
    expect(end.next).toBeNull();
  });

  test("resumes list and search at each byte boundary, crossing into archived results without gaps", async () => {
    const { result, sessions, start, clock, caller } = setup();
    const active = [caller],
      archived: string[] = [];
    for (let index = 0; index < 48; index++) {
      clock.advance(1);
      const id = start();
      sessions.rename({ session: id, title: "🐋".repeat(100) });
      if (index % 2) {
        await sessions.archive({ session: id, archived: true });
        archived.unshift(id);
      } else active.unshift(id);
    }
    const listed: string[] = [];
    let offset: number | null = 0;
    do {
      const page: { sessions: { id: string }[]; next: number | null; total: number } = await result(
        "session_list",
        { offset },
      );
      expect(page.total).toBe(active.length);
      expect(page.sessions.length).toBeGreaterThan(0);
      expect(page.sessions.length).toBeLessThan(active.length);
      listed.push(...page.sessions.map((row) => row.id));
      offset = page.next;
    } while (offset !== null);
    expect(listed).toEqual(active);
    const found: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page: SearchPage = await result("session_search", {
        cursor,
        query: "api ".repeat(10) + "ignored",
      });
      expect(page.sessions.length).toBeLessThanOrEqual(20);
      found.push(...page.sessions.map((row) => row.id));
      cursor = page.next;
    } while (cursor !== null);
    expect(found).toEqual([...active, ...archived]);
  });

  test("stops after 20,000 archived rows even without a match, then resumes at the next row", async () => {
    const { db, result } = setup();
    db.exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<30000)
      INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,archived_at)
      SELECT 's'||i,'p','test',CASE WHEN i=10000 THEN 'match' ELSE '' END,'idle',1,1,0,i FROM ids`);
    const page = await result<SearchPage>("session_search", { query: "match" });
    expect(page.sessions).toEqual([]);
    expect(page.next).toBeTypeOf("string");
    expect(await result("session_search", { query: "match", cursor: page.next })).toMatchObject({
      sessions: [{ id: "s10000" }],
      next: null,
    });
  });

  test("renders each item as plain fields, hiding thinking, unknown items, request details and tool output", async () => {
    const { db, caller, result } = setup();
    const examples = itemExamples.map((item) => timelineItemSchema.parse(item));
    const selected = [
      ...["user", "agent", "notice", "thinking", "compaction", "page"].map((kind) =>
        examples.find((item) => item.kind === kind),
      ),
      ...["read", "edit", "command", "search", "fetch", "other"].map((kind) =>
        examples.find((item) => item.kind === "tool" && item.tool.kind === kind),
      ),
      ...["approval", "question", "trust", "secret"].map((kind) =>
        examples.find((item) => item.kind === "request" && item.details.kind === kind),
      ),
      { kind: "turn-end", outcome: "failed", error: "Failure" },
      { kind: "future" },
    ];
    const insert = db.prepare(
      "INSERT INTO timeline_items (session_id,seq,id,rev,open,body) VALUES (?, ?, ?, ?, 0, ?)",
    );
    selected.forEach((item, index) => {
      expect(item).toBeDefined();
      const seq = index + 1;
      insert.run(caller, seq, String(seq), seq, JSON.stringify({ ...item, seq }));
    });
    const page = await result<ReadPage>("session_read", { session: caller });
    expect(page.skipped).toBe(3);
    expect(page.items).toMatchObject([
      { kind: "user", text: expect.any(String) },
      { kind: "agent", text: expect.any(String) },
      { kind: "notice", text: expect.any(String) },
      { kind: "compaction", trigger: expect.any(String), status: expect.any(String) },
      { tool: "read", title: "src/folders.ts" },
      { tool: "edit", title: expect.stringContaining("src/new.ts") },
      { tool: "command", title: "pnpm test", status: "done" },
      { tool: "search", title: "FolderEntry" },
      { tool: "fetch", title: "https://example.com/docs" },
      { tool: "other", title: "Look up issue 36" },
      { request: "approval", id: expect.any(String), title: expect.any(String) },
      {
        request: "question",
        questions: [
          expect.objectContaining({ text: expect.any(String), options: expect.any(Array) }),
          expect.anything(),
        ],
      },
      { request: "trust" },
      { request: "secret" },
      { kind: "turn-end", outcome: "failed", error: "Failure" },
    ]);
    for (const item of page.items.slice(-3, -1))
      expect(Object.keys(item).sort()).toEqual(["kind", "request", "seq", "status"]);
    expect(JSON.stringify(page)).not.toContain("12 tests passed");
  });

  test("keeps the newest fitting items, cuts even a single huge item and pages to the first message", async () => {
    const { result, agent, running, sessions, data } = setup();
    const session = await running();
    for (let index = 0; index < 12; index++)
      agent.report({
        type: "item-added",
        key: String(index),
        content: {
          kind: "agent",
          author: "Tester",
          model: null,
          streaming: false,
          text: "🐋".repeat(index === 11 ? 100_000 : 1500),
        },
      });
    agent.report({ type: "turn-ended", outcome: "done" });
    sessions.markUnread({ session });
    const page = await result<ReadPage>("session_read", { session, itemChars: 4000 });
    expect(page).toMatchObject({ older: true, items: [{ seq: 13, kind: "agent", cut: true }] });
    expect(Array.from(page.items[0]!.text!).length).toBeGreaterThan(1000);
    const first = await result<ReadPage>("session_read", { session, itemChars: 200 });
    expect(Array.from(first.items[0]!.text!)).toHaveLength(200);
    const seqs = first.items.map((item) => item.seq);
    let older = first.older;
    while (older) {
      const next = await result<ReadPage>("session_read", {
        session,
        before: seqs[0],
        itemChars: 200,
      });
      expect(next.items.length).toBeGreaterThan(0);
      seqs.unshift(...next.items.map((item) => item.seq));
      older = next.older;
    }
    expect(seqs).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
    expect(data(session).unread).toBe(true);
  });

  test("a hidden item between two full pages counts on the page that crosses it", async () => {
    const { agent, running, result } = setup();
    const session = await running();
    for (const key of ["first", "hidden", "last"]) {
      agent.report({
        type: "item-added",
        key,
        content:
          key === "hidden"
            ? { kind: "thinking", text: "Hidden", streaming: false }
            : {
                kind: "agent",
                text: "🐋".repeat(1200),
                author: "Test",
                model: null,
                streaming: false,
              },
      });
    }
    agent.report({ type: "turn-ended", outcome: "done" });
    const newest = await result<ReadPage>("session_read", { session, itemChars: 4000 });
    expect(newest).toMatchObject({ older: true, items: [{ seq: 4 }], skipped: 0 });
    expect(
      await result("session_read", { session, before: newest.items[0]!.seq, itemChars: 4000 }),
    ).toMatchObject({ older: false, items: [{ seq: 1 }, { seq: 2 }], skipped: 1 });
  });

  test("a long hidden run takes bounded reads and resumes without losing rows", async () => {
    const { db, caller, result, sessions } = setup();
    const insert = db.prepare(
      "INSERT INTO timeline_items (session_id,seq,id,rev,open,body) VALUES (?, ?, ?, ?, 0, ?)",
    );
    for (let seq = 1; seq <= 5001; seq++) {
      insert.run(
        caller,
        seq,
        String(seq),
        seq,
        JSON.stringify({ kind: seq === 1 ? "notice" : "thinking", seq, text: "entry" }),
      );
    }
    const fetch = vi.spyOn(sessions, "fetch");
    let before: number | undefined;
    let skipped = 0;
    for (;;) {
      fetch.mockClear();
      const page: ReadPage = await result("session_read", { session: caller, before });
      expect(fetch.mock.calls.length).toBeLessThanOrEqual(4);
      skipped += page.skipped;
      if (!page.older) {
        expect(page.items).toMatchObject([{ seq: 1 }]);
        break;
      }
      expect(page.items).toEqual([]);
      expect(page.next).toBeLessThan(before ?? 5002);
      before = page.next;
    }
    expect(skipped).toBe(5000);
  });

  test("reads through pages of hidden items and preserves the latest version of visible text", async () => {
    const { agent, running, result } = setup();
    const session = await running();
    agent.report({
      type: "item-added",
      key: "a",
      content: { kind: "agent", author: "Test", model: null, text: "First", streaming: true },
    });
    agent.report({ type: "text-appended", key: "a", text: " and last" });
    for (let i = 0; i < 60; i++)
      agent.report({
        type: "item-added",
        key: String(i),
        content: { kind: "thinking", text: "Hidden", streaming: false },
      });
    agent.report({ type: "turn-ended", outcome: "done" });
    expect(await result("session_read", { session })).toMatchObject({
      items: [{ seq: 1 }, { seq: 2, text: "First and last" }],
      skipped: 60,
      older: false,
    });
  });

  test("escalates a database failure on a tool read", async () => {
    const { db, failed, call, caller } = setup();
    db.exec("DROP TABLE timeline_items");
    await call("session_read", { session: caller });
    expect(failed).toHaveLength(1);
  });

  test("reads, lists, searches and waits scrub text recorded before the target received a secret", async () => {
    const { db, sessions, agent, result, data, failed } = setup();
    const value = randomUUID();
    const branch = "topic/" + value;
    db.prepare(
      "INSERT INTO worktrees VALUES ('tree', ?, NULL, '/repo', '/tree', '/tree', ?, '{}', 'head', 'creating', 0, NULL, NULL)",
    ).run(project, branch);
    const session = sessions.start(
      { project, agent: "test", model: value },
      {
        id: "tree",
        branch,
        state: "ready",
        folder: "/tree",
        sessionFolder: "/tree",
        repository: "/repo",
      },
    ).session.id;
    sessions.rename({ session, title: "Review " + value });
    sessions.send({ session, text: "go" });
    await tick();
    expect(failed).toEqual([]);
    agent.report({
      type: "item-added",
      key: "first",
      content: {
        kind: "agent",
        text: "Earlier " + value,
        author: "Test",
        model: null,
        streaming: false,
      },
    });
    const pending = sessions.askForSecret(
      session,
      { label: "Publish", reason: "Test" },
      new AbortController().signal,
    );
    sessions.answer({
      session,
      request: data(session).request!.id,
      answer: { kind: "secret", value },
    });
    await pending;
    agent.report({ type: "turn-ended", outcome: "done" });
    db.prepare("UPDATE worktrees SET folder=? WHERE id='tree'").run("/" + value);
    const trees = JSON.stringify(await result("worktree_list", {}));
    expect(trees).not.toContain(value);
    expect(trees).toContain("topic/[secret]");
    expect(trees).toContain("Review [secret]");
    expect(trees).toContain("/[secret]");
    const read = await result<ReadPage>("session_read", { session });
    expect.soft(read.items.some((item) => item.text === "Earlier [secret]")).toBe(true);
    const wait = await result<{ sessions: { lastMessage: { text: string } }[] }>("session_wait", {
      sessions: [session],
    });
    expect.soft(wait.sessions[0]!.lastMessage.text === "Earlier [secret]").toBe(true);
    const list = await result<SearchPage>("session_list", {});
    const search = await result<SearchPage>("session_search", { query: "Review" });
    for (const row of [
      read.session,
      list.sessions.find((row) => row.id === session),
      search.sessions[0],
    ]) {
      const text = JSON.stringify(row);
      expect.soft(text.includes("Review [secret]")).toBe(true);
      expect.soft(text.includes("topic/[secret]")).toBe(true);
      expect.soft(text.includes(value)).toBe(false);
    }
  });

  test("scrubs a given value from reads, waits, searches and the new session's first message", async () => {
    const { sessions, agent, result, launch, running, data, logs, db } = setup();
    const session = await running();
    const value = randomUUID();
    const pending = sessions.askForSecret(
      session,
      { label: "Publish", reason: "Test" },
      new AbortController().signal,
    );
    sessions.answer({
      session,
      request: data(session).request!.id,
      answer: { kind: "secret", value },
    });
    await pending;
    agent.report({
      type: "item-added",
      key: "reply",
      content: {
        kind: "agent",
        text: "Used " + value,
        author: "Test",
        model: null,
        streaming: false,
      },
    });
    agent.report({ type: "turn-ended", outcome: "done" });
    const child = await launch({ title: "Job " + value, text: "Send " + value }, session);
    for (const key of ["branch", "baseBranch"]) {
      await expect(
        result("session_start", { text: "folder", worktree: true, [key]: value }, session),
      ).rejects.toThrow(/invalid_input/);
    }
    expect(child).toMatchObject({ session: { title: "Job [secret]" } });
    const answers = [
      await result("session_read", { session }),
      await result("session_read", { session: child.session.id }),
      await result("session_wait", { sessions: [session] }),
      await result("session_search", { query: "Job" }),
    ];
    for (const answer of answers) expect(JSON.stringify(answer)).toContain("[secret]");
    expect(
      JSON.stringify([answers, logs, db.prepare("SELECT body FROM timeline_items").all()]).includes(
        value,
      ),
    ).toBe(false);
  });
});

describe("one blocking wait", () => {
  test.each(["done", "error", "stopped", "idle", "needs-you"] as const)(
    "returns immediately for %s",
    async (state) => {
      const { result, running, start, agent, sessions } = setup();
      const session = state === "idle" ? start() : await running();
      if (state === "needs-you")
        void sessions.askForSecret(
          session,
          { label: "Token", reason: null },
          new AbortController().signal,
        );
      if (state === "done") agent.report({ type: "turn-ended", outcome: "done" });
      if (state === "error")
        agent.report({ type: "turn-ended", outcome: "failed", error: "Failed" });
      if (state === "stopped") {
        const stopped = sessions.stop({ session });
        agent.report({ type: "turn-ended", outcome: "interrupted" });
        await stopped;
      }
      expect(await result("session_wait", { sessions: [session] })).toMatchObject({
        outcome: "changed",
        sessions: [{ id: session, state, lastMessage: null }],
      });
    },
  );

  test("one request ends a wait on two sessions and gives its id", async () => {
    const { running, result, sessions, data } = setup();
    const first = await running(),
      second = await running();
    const waiting = result("session_wait", { sessions: [first, second] });
    await tick();
    void sessions.askForSecret(
      second,
      { label: "Token", reason: null },
      new AbortController().signal,
    );
    expect(await waiting).toMatchObject({
      outcome: "changed",
      sessions: [
        { id: first, state: "working" },
        {
          id: second,
          state: "needs-you",
          request: { kind: "secret", id: data(second).request!.id },
        },
      ],
    });
  });

  test("a hold keeps a completed turn working until it ends, with no intermediate wake", async () => {
    const { running, result, clock, agent, sessions } = setup();
    const session = await running();
    sessions.setHold(session, { reason: "Building", until: clock.now() + 2000 });
    let settled = false;
    const pending = result("session_wait", { sessions: [session] }).then((reply) => {
      settled = true;
      return reply;
    });
    await tick();
    agent.report({ type: "turn-ended", outcome: "done" });
    clock.advance(1999);
    await tick();
    expect(settled).toBe(false);
    clock.advance(1);
    expect(await pending).toMatchObject({ outcome: "changed", sessions: [{ state: "done" }] });
  });

  test.each([1000, undefined, 60000])("times out only at the deadline %s", async (timeoutMs) => {
    const { clock, running, result } = setup();
    const session = await running();
    let settled = false;
    const pending = result("session_wait", { sessions: [session], timeoutMs }).then((reply) => {
      settled = true;
      return reply;
    });
    await tick();
    clock.advance((timeoutMs ?? 30000) - 1);
    await tick();
    expect(settled).toBe(false);
    clock.advance(1);
    expect(await pending).toMatchObject({
      outcome: "timed_out",
      sessions: [{ id: session, state: "working" }],
    });
  });

  test("rejects self and any missing id even alongside an idle session", async () => {
    const { caller, start, call } = setup();
    expect(await call("session_wait", { sessions: [caller] })).toEqual({
      error: "invalid_input: A session cannot wait on itself",
    });
    expect(await call("session_wait", { sessions: [start(), "absent"] })).toEqual({
      error: expect.stringMatching(/^not_found: /),
    });
  });

  test("the 65th wait is busy until cancellation or shutdown releases a place", async () => {
    const { call, grant, start, running, clock } = setup();
    const session = await running();
    const callers = Array.from({ length: 17 }, start);
    const initial = clock.pending;
    const controller = new AbortController();
    const wait = (index: number) =>
      call(
        "session_wait",
        { sessions: [session] },
        callers[Math.floor(index / 4)],
        index === 0 ? controller.signal : undefined,
      );
    const pending = Array.from({ length: 64 }, (_, i) => wait(i));
    await tick();
    expect(clock.pending).toBe(initial + 64);
    expect(await wait(64)).toEqual({ error: expect.stringMatching(/^busy: /) });
    controller.abort();
    expect(await pending.shift()).toEqual({ error: cancelledText });
    pending.push(wait(64));
    await tick();
    expect(clock.pending).toBe(initial + 64);
    for (const id of callers) endCalls(grant(id), stoppingText);
    expect(await Promise.all(pending)).toEqual(Array(64).fill({ error: stoppingText }));
    expect(clock.pending).toBe(initial);
  });

  test("fits the newest messages of eight sessions, even behind a page of notices", async () => {
    const { running, result, agent, sessions } = setup();
    const ids = [];
    for (let i = 0; i < 8; i++) {
      const id = await running();
      ids.push(id);
      for (const text of ["old", "🐋".repeat(4000)])
        agent.report({
          type: "item-added",
          key: text.slice(0, 2),
          content: { kind: "agent", author: "Tester", model: null, streaming: false, text },
        });
      agent.report({ type: "turn-ended", outcome: "done" });
      for (let j = 0; j < 55; j++) sessions.addNotice(id, "later");
    }
    expect(await result("session_wait", { sessions: [ids[0]] })).toMatchObject({
      sessions: [{ lastMessage: { text: "🐋".repeat(999) + "…" } }],
    });
    const page = await result<{ sessions: { lastMessage: { text: string; seq: number } }[] }>(
      "session_wait",
      { sessions: ids },
    );
    expect(page.sessions).toHaveLength(8);
    for (const { lastMessage } of page.sessions) {
      expect(lastMessage.seq).toBe(3);
      expect(lastMessage.text).toMatch(/^🐋/);
    }
  });
});

test("worktree pages include self, archived, missing and removed records, with a stable position even on byte cuts", async () => {
  const { caller, start, sessions, db, result, call } = setup();
  const attach = db.prepare(
    "INSERT INTO worktrees VALUES (?, ?, ?, '/repo', ?, ?, ?, ?, 'head', ?, ?, NULL, NULL)",
  );
  const expected = [];
  for (let i = 0; i < 52; i++) {
    const session = i === 0 ? caller : start();
    const id = randomUUID();
    const state = ["ready", "missing", "removed"][i % 3];
    const folder = "/" + "🐋".repeat(250) + i;
    const created = 100 + Math.floor(i / 25);
    attach.run(
      id,
      project,
      session,
      folder,
      folder,
      "z".repeat(197) + i,
      '{"kind":"current"}',
      state,
      created,
    );
    if (i === 4) await sessions.archive({ session, archived: true });
    db.prepare("UPDATE sessions SET worktree_id=?, title=? WHERE id=?").run(
      id,
      "🐋".repeat(110),
      session,
    );
    expected.push({ session, id, created, state });
  }
  attach.run(
    randomUUID(),
    project,
    null,
    "/pending",
    "/pending",
    "private",
    '{"kind":"current"}',
    "creating",
    333,
  );
  expected.sort((a, b) => b.created - a.created || b.id.localeCompare(a.id));
  type Page = {
    worktrees: {
      session: string;
      state: string;
      folderCut: boolean;
      folder: string;
      title: string;
    }[];
    next: string | null;
  };
  let cursor: string | undefined;
  const seen = [];
  do {
    const page: Page = await result("worktree_list", { cursor, ...(cursor ? { project } : {}) });
    expect(encodedBytes(page)).toBeLessThanOrEqual(8192);
    expect(page.worktrees.length).toBeGreaterThan(0);
    expect(page.worktrees.length).toBeLessThan(20);
    for (const row of page.worktrees) {
      expect(row.folderCut).toBe(true);
      expect(Array.from(row.folder)).toHaveLength(200);
      expect(Array.from(row.title)).toHaveLength(100);
      seen.push({ session: row.session, state: row.state });
    }
    if (page.next) expect(page.next).not.toBe(cursor);
    cursor = page.next ?? undefined;
  } while (cursor);
  expect(seen).toEqual(expected.map(({ session, state }) => ({ session, state })));
  db.exec("UPDATE worktrees SET folder='/' || id, branch=id; UPDATE sessions SET title='short'");
  expect(new SessionStore(db).listWorktrees(project)).toHaveLength(21);
  const full = await result<Page>("worktree_list", {});
  expect(full.worktrees).toHaveLength(20);
  const detached = randomUUID();
  attach.run(detached, project, null, "/kept", "/kept", "kept", '{"kind":"current"}', "ready", 334);
  expect((await result<Page>("worktree_list", {})).worktrees[0]).toMatchObject({
    session: null,
    title: "Deleted session",
    folder: "/kept",
  });
  expect(full.next).toBeTruthy();
  expect(encodedBytes(full)).toBeLessThanOrEqual(8192);
  expect(await result("worktree_list", { project: "other" })).toEqual({
    worktrees: [],
    next: null,
  });
  expect(await call("worktree_list", { project: "nope" })).toMatchObject({
    error: expect.stringContaining("not_found"),
  });
  for (const text of [
    "0",
    "null",
    "{}",
    '{"at":2,"id":"s"}',
    JSON.stringify({ id: randomUUID(), at: 1 }),
    JSON.stringify({ at: 1, id: randomUUID(), extra: 2 }),
  ]) {
    expect(
      await call("worktree_list", { cursor: Buffer.from(text).toString("base64url") }),
    ).toMatchObject({ error: expect.stringContaining("invalid_input") });
  }
});

test("move tool schemas bound bytes and code points and never take a session", () => {
  const valid = (args: object) =>
    catalogue.entries.get("session_move_to_worktree")!.input.safeParse(args).success;
  expect(valid({ branch: "🐋".repeat(50), hint: "🐋".repeat(500) })).toBe(true);
  expect(valid({ hint: "" })).toBe(true);
  for (const input of [
    { branch: "" },
    { branch: "🐋".repeat(51) },
    { hint: "🐋".repeat(501) },
    { session: "other" },
  ])
    expect(valid(input)).toBe(false);
  for (const input of [
    { project: "" },
    { cursor: "x".repeat(201) },
    { project: "x".repeat(201) },
    { session: "other" },
  ])
    expect(catalogue.entries.get("worktree_list")!.input.safeParse(input).success).toBe(false);
});

test("a start explains a missing agent and points unknown projects to project_list", async () => {
  const { call } = setup();
  expect(await call("session_start", { text: "go", agent: "missing" })).toEqual({
    error: expect.stringContaining("Install it"),
  });
  for (const tool of ["session_start", "session_list", "worktree_list"])
    expect(
      await call(tool, { project: "API", ...(tool === "session_start" && { text: "go" }) }),
    ).toEqual({ error: expect.stringMatching(/^not_found: .*project_list/) });
});

test("a session of a project reaches no session of another project", async () => {
  const h = setupMissions();
  const shop = await begin(h, { title: "Shop" });
  const site = await begin(h, { title: "Website" });
  const launch = async (chief: string, title: string) => {
    const [part] = await addParts(h, chief, title);
    return launchPart(h, chief, part!);
  };
  const thread = await launch(shop.chief, "Basket");
  const sibling = await launch(shop.chief, "Till");
  const other = await launch(site.chief, "Secret page");
  const { session: child } = await h.result<{ session: { id: string } }>(
    "subagent_start",
    { text: "go" },
    thread,
  );
  const { session: otherChild } = await h.result<{ session: { id: string } }>(
    "subagent_start",
    { text: "go" },
    other,
  );
  await settle();
  const outside = h.start();
  const theirs = [site.chief, other, otherChild.id];

  const seen = async (caller: string) => {
    const listed: string[] = [];
    for (let offset: number | null = 0; offset !== null;) {
      const page: { sessions: { id: string }[]; next: number | null } = await h.result(
        "session_list",
        { offset },
        caller,
      );
      listed.push(...page.sessions.map(({ id }) => id));
      offset = page.next;
    }
    return listed;
  };
  const found = async (query: string, caller: string) =>
    (await h.result<{ sessions: { id: string }[] }>("session_search", { query }, caller)).sessions;

  for (const caller of [shop.chief, thread, child.id]) {
    for (const session of theirs)
      for (const [tool, input] of [
        ["session_read", { session }],
        ["session_send", { session, text: "Hello" }],
        ["session_stop", { session }],
        ["session_update", { session, title: "Mine" }],
        ["session_set_model", { session, model: "small" }],
        ["session_queue", { session }],
        ["session_unqueue", { session, entry: randomUUID() }],
        ["session_wait", { sessions: [outside, session], timeoutMs: 1000 }],
      ] as const) {
        const answer = await h.call(tool, input, caller);
        expect(answer).toMatchObject({
          error: expect.stringMatching(/^not_allowed: .*another project.*mission_message/),
        });
        expect(JSON.stringify(answer)).not.toMatch(/Website|Secret page/);
      }
    const all = await seen(caller);
    expect(all).toEqual(expect.arrayContaining([shop.chief, thread, sibling, child.id, outside]));
    expect(all.filter((id) => theirs.includes(id))).toEqual([]);
    expect(await found("Secret page", caller)).toEqual([]);
    expect(await found("Till", caller)).toMatchObject([{ id: sibling }]);
    for (const session of [shop.chief, sibling, outside])
      expect(await h.call("session_read", { session }, caller)).toHaveProperty("text");
  }

  expect(await seen(h.caller)).toEqual(expect.arrayContaining([shop.chief, thread, ...theirs]));
  expect(await found("Secret page", h.caller)).toMatchObject([{ id: other }]);
  expect(await h.call("session_read", { session: other }, h.caller)).toHaveProperty("text");

  await h.end(otherChild.id);
  await h.end(other);
  await h.end(other);
  await h.ask("sessions.archive", { session: other, archived: true });
  expect(await found("Secret page", shop.chief)).toEqual([]);
  expect(await found("Secret page", h.caller)).toMatchObject([{ id: other }]);
});

test("a proposal belongs to this turn and gives no authority to move", async () => {
  const { running, data, result, call } = setup();
  const session = await running();
  for (const args of [
    { reason: " " },
    { reason: "x".repeat(501) },
    { reason: "ok", session },
    { reason: "ok", computer: "Desk" },
    { reason: "ok", approve: true },
  ])
    expect(await call("session_propose_move", args, session)).toHaveProperty("error");
  expect(
    await result("session_propose_move", { reason: "  Run the build there  " }, session),
  ).toEqual({ pending: true });
  expect(data(session).moveProposal).toMatchObject({
    reason: "Run the build there",
    state: "offered",
  });
  expect(data(session).move).toBeUndefined();
  expect(data(session).state).toBe("working");
});
