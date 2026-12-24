import { sampleDirectory } from "../mcp/mock";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { noArchived, noCapabilities } from "./data";
import { requestClosedText, type RequestKind } from "../requests/model";
import { requestOf } from "../test/requests";
import {
  day,
  hour,
  minute,
  needing,
  openItem,
  project,
  session,
  T0,
  useFakeClock,
} from "../test/sessions";
import type { SourceChange } from "./data";
import { createMockSource, olderPageDelay, sampleAgents, sampleSettings } from "./mock";
import { requestKinds, sectionOf, sessionStates, type Session } from "./model";
import { sampleSet } from "./sample";

beforeEach(() => useFakeClock());
afterEach(() => {
  vi.useRealTimers();
});

function setUp(start: Session = session("a", { pinnedAt: T0 - hour, snoozedUntil: T0 + hour })) {
  const source = createMockSource({ projects: [project("p1")], sessions: [start] });
  const changes: SourceChange[] = [];
  source.subscribe((change) => changes.push(change));
  const latest = () => source.getState()!.sessions.find((entry) => entry.id === start.id)!;
  return { source, changes, latest, start };
}

describe("mock source", () => {
  test("delivers its sample set as it is made", () => {
    const sample = { projects: [project("p1")], sessions: [session("a")] };
    expect(createMockSource(sample).getState()).toEqual({
      ...sample,
      machines: [],
      mcp: sampleDirectory("p1"),
      settings: sampleSettings,
      archivedCount: 0,
      archived: noArchived,
    });
  });

  test("rename sets the trimmed text", async () => {
    const { source, changes, latest } = setUp();
    await source.rename("a", "  New name \n");
    expect(latest().title).toBe("New name");
    expect(changes[0]!.sessions).toEqual([latest()]);
  });

  test("snooze sets the time it wakes", async () => {
    const { source, latest } = setUp(session("a"));
    await source.snooze("a", T0 + 3 * hour);
    expect(latest().snoozedUntil).toBe(T0 + 3 * hour);
  });

  test("an action on an unknown session fails as the server does, and changes nothing", async () => {
    const { source, changes } = setUp();
    expect(await source.pin("nope")).toEqual({
      ok: false,
      failure: { code: "not_found", message: 'No session has the id "nope"' },
    });
    expect(changes).toEqual([]);
  });

  test("put and remove change whole entities and notify subscribers", () => {
    const { source, changes } = setUp();
    const changed = needing("a", "secret", T0);
    source.put({ sessions: [changed, session("b")], projects: [project("p2")] });
    expect(source.getState()!.sessions).toEqual([changed, session("b")]);
    expect(source.getState()!.projects.map((entry) => entry.id)).toEqual(["p1", "p2"]);
    source.remove({ sessions: ["a"], projects: ["p1"] });
    expect(source.getState()!.sessions).toEqual([session("b")]);
    expect(changes.at(-1)).toEqual({
      projects: [],
      sessions: [],
      removedProjects: ["p1"],
      removedSessions: ["a"],
    });
  });

  test("an unsubscribed listener hears nothing more", async () => {
    const source = createMockSource({ projects: [], sessions: [session("a")] });
    const listener = vi.fn();
    source.subscribe(listener)();
    await source.pin("a");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("agents and starting a session", () => {
  const sample = { projects: [project("p1")], sessions: [session("a")] };
  const ready = sampleAgents.find((agent) => agent.state === "ready")!;

  test("the sample agents are two ready and one in each other state, each not ready with a message", async () => {
    const listed = await createMockSource(sample).listAgents();
    expect(listed).toEqual({ ok: true, value: sampleAgents });
    expect(sampleAgents.map((agent) => agent.state).toSorted()).toEqual(
      ["missing", "outdated", "ready", "ready", "signed-out", "unknown"].toSorted(),
    );
    expect(ready.message).toBeNull();
    for (const agent of sampleAgents.filter((entry) => entry.state !== "ready")) {
      expect(agent.message).toBeTruthy();
    }
  });

  test("a test can give its own agents", async () => {
    const own = [
      {
        id: "mine",
        name: "Mine",
        state: "ready" as const,
        version: null,
        message: null,
        modes: null,
        capabilities: noCapabilities,
      },
    ];
    expect(await createMockSource(sample, { agents: own }).listAgents()).toEqual({
      ok: true,
      value: own,
    });
  });

  test("starting adds an idle session with no title in the project, then plays a reply", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: T0 });
    const source = createMockSource(sample);
    const changes: SourceChange[] = [];
    source.subscribe((change) => changes.push(change));
    const outcome = await source.startSession({
      project: "p1",
      agent: ready.id,
      text: "hello",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    if (outcome.outcome !== "started") throw new Error("Not started");
    expect(outcome.session).not.toBe("a");
    const added = source.getState()!.sessions.find((entry) => entry.id === outcome.session)!;
    expect(added).toMatchObject({ project: "p1", title: "", lastActivity: T0 });
    expect(changes[0]!.sessions[0]).toMatchObject({ id: outcome.session, state: "idle" });
    expect(added.state).toBe("working");
    const items: string[] = [];
    source.subscribeTimeline(outcome.session, {
      item: (item) => items.push(item.kind),
      reload: () => {},
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(items).toContain("agent");
    expect(source.getState()!.sessions.find((entry) => entry.id === outcome.session)!.state).toBe(
      "done",
    );
  });

  test("two starts make two sessions with different ids", async () => {
    const source = createMockSource(sample);
    const first = await source.startSession({
      project: "p1",
      agent: ready.id,
      text: "a",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    const second = await source.startSession({
      project: "p1",
      agent: ready.id,
      text: "b",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    expect(first).toMatchObject({ outcome: "started" });
    expect(second).toMatchObject({ outcome: "started" });
    expect(source.getState()!.sessions).toHaveLength(3);
  });

  test.each(sampleAgents.filter((agent) => agent.state !== "ready"))(
    "an agent that is $state fails with its message and no session",
    async (agent) => {
      const source = createMockSource(sample);
      expect(
        await source.startSession({
          project: "p1",
          agent: agent.id,
          text: "hi",
          mode: null,
          model: null,
          thinkingLevel: null,
        }),
      ).toEqual({
        outcome: "not-started",
        failure: { message: agent.message, code: "agent_unavailable" },
      });
      expect(source.getState()!.sessions).toHaveLength(1);
    },
  );

  test("an agent or a project the source does not have fails with no session", async () => {
    const source = createMockSource(sample);
    expect(
      await source.startSession({
        project: "p1",
        agent: "nope",
        text: "hi",
        mode: null,
        model: null,
        thinkingLevel: null,
      }),
    ).toMatchObject({
      outcome: "not-started",
      failure: { code: "agent_unavailable" },
    });
    expect(
      await source.startSession({
        project: "nope",
        agent: ready.id,
        text: "hi",
        mode: null,
        model: null,
        thinkingLevel: null,
      }),
    ).toMatchObject({
      outcome: "not-started",
      failure: { code: "not_found" },
    });
    expect(source.getState()!.sessions).toHaveLength(1);
  });
});

describe("the sample set", () => {
  const { projects, sessions } = sampleSet(T0);

  test("has three projects, one of them with no sessions", () => {
    expect(projects.length).toBeGreaterThanOrEqual(3);
    expect(projects.some((entry) => !sessions.some((s) => s.project === entry.id))).toBe(true);
  });

  test("has at least 25 sessions with unique ids", () => {
    expect(sessions.length).toBeGreaterThanOrEqual(25);
    expect(new Set(sessions.map((entry) => entry.id)).size).toBe(sessions.length);
  });

  test("has every state, every request kind and unread sessions", () => {
    expect(new Set(sessions.map((entry) => entry.state))).toEqual(new Set(sessionStates));
    const kinds = sessions.flatMap((entry) =>
      entry.state === "needs-you" ? [entry.request.kind] : [],
    );
    expect(new Set(kinds)).toEqual(new Set(requestKinds));
    expect(sessions.filter((entry) => entry.unread).length).toBeGreaterThanOrEqual(2);
  });

  test("has two pinned and two snoozed sessions, one waking a few minutes after start", () => {
    const placed = (section: string) => sessions.filter((s) => sectionOf(s, T0) === section);
    expect(sessions.filter((entry) => entry.pinnedAt !== null).length).toBeGreaterThanOrEqual(2);
    expect(
      placed("sessions").filter((entry) => entry.pinnedAt !== null).length,
    ).toBeGreaterThanOrEqual(2);
    const snoozed = placed("snoozed");
    expect(snoozed.length).toBeGreaterThanOrEqual(2);
    expect(
      snoozed.some(
        (entry) => entry.snoozedUntil! - T0 > 0 && entry.snoozedUntil! - T0 <= 10 * minute,
      ),
    ).toBe(true);
    expect(placed("archived").length).toBeGreaterThanOrEqual(8);
  });

  test("has one session with an empty title and one title long enough to be cut", () => {
    expect(sessions.filter((entry) => entry.title === "")).toHaveLength(1);
    expect(sessions.some((entry) => entry.title.length > 80)).toBe(true);
  });

  test("has its times relative to the start", () => {
    const later = sampleSet(T0 + day);
    expect(later.sessions[0]!.lastActivity - sessions[0]!.lastActivity).toBe(day);
  });

  test("has the row the desktop smoke check waits for", () => {
    expect(sessions.some((entry) => entry.title === "Release checklist v0.0.1")).toBe(true);
  });

  test("every session belongs to a listed project", () => {
    const ids = new Set(projects.map((entry) => entry.id));
    expect(sessions.every((entry) => ids.has(entry.project))).toBe(true);
  });
});

describe("requests, modes, trust and settings", () => {
  function needingSource(kind: RequestKind = "approval", settings?: null) {
    const request = requestOf(kind, "a-r");
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [needing("a", kind, T0, { agent: "sample-ready", mode: "ask" })],
      timelines: { a: [openItem(request)] },
      ...(settings === null && { settings }),
    });
    const entry = () => source.getState()!.sessions.find((candidate) => candidate.id === "a")!;
    const trust = () => source.getState()!.projects[0]!.trust;
    return { source, entry, trust, request };
  }

  test("the sample agents offer the modes the ladder gives, and one ready agent has no auto mode", () => {
    expect(sampleAgents[0]).toMatchObject({ id: "sample-ready", state: "ready" });
    expect(sampleAgents[0]!.modes).toEqual([
      { mode: "ask", enforcedBy: "agent" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "auto", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ]);
    const careful = sampleAgents.find((agent) => agent.id === "sample-careful")!;
    expect(careful.state).toBe("ready");
    expect(careful.modes!.map((entry) => entry.mode)).toEqual([
      "ask",
      "accept-edits",
      "full-access",
    ]);
    expect(careful.modes!.some((entry) => entry.enforcedBy === "app")).toBe(true);
  });

  test("the sample set has settings, varied trust, and modes that each session's agent offers", () => {
    const set = sampleSet(T0);
    expect(set.settings).toEqual({
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      onlyHere: [],
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      newSessionAgent: null,
      titleWriter: null,
      titleApi: null,
      worktreeFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      worktreeIdleDays: 14,
      worktreeSweep: false,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      allowPortForwardStreams: true,
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      projectsFolder: null,
    });
    expect(new Set(set.projects.map((entry) => entry.trust))).toEqual(
      new Set(["ask", "trusted", "untrusted"]),
    );
    for (const entry of set.sessions) {
      const offered = sampleAgents.find((agent) => agent.id === entry.agent)!.modes!;
      expect(offered.map((candidate) => candidate.mode)).toContain(entry.mode);
    }
    expect(new Set(set.sessions.map((entry) => entry.mode)).size).toBeGreaterThan(1);
    expect(new Set(set.sessions.map((entry) => entry.agent)).size).toBeGreaterThan(1);
  });

  test("a sample session that needs the user has a summary whose seq is its open request item", async () => {
    const source = createMockSource(sampleSet(T0));
    const waiting = source.getState()!.sessions.filter((entry) => entry.state === "needs-you");
    expect(waiting).toHaveLength(4);
    for (const entry of waiting) {
      const page = await source.fetchTimeline(entry.id, entry.request!.seq + 1);
      expect(page.items.at(-1)).toMatchObject({
        kind: "request",
        request: entry.request!.id,
        outcome: "open",
        seq: entry.request!.seq,
      });
    }
  });

  test("a request asked by a script has a summary whose seq is its item's", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: T0 });
    const source = createMockSource({ projects: [project("p1")], sessions: [session("a")] });
    await source.send("a", "approval", "start");
    await vi.advanceTimersByTimeAsync(60_000);
    const entry = source.getState()!.sessions[0]!;
    if (entry.state !== "needs-you") throw new Error("The session does not need the user");
    const fetching = source.fetchTimeline("a", entry.request.seq + 1);
    await vi.advanceTimersByTimeAsync(olderPageDelay);
    const page = await fetching;
    expect(page.items.at(-1)).toMatchObject({
      kind: "request",
      request: entry.request.id,
      seq: entry.request.seq,
    });
  });

  test("request details give the open request, and fail once it closes", async () => {
    const { source, request } = needingSource();
    expect(await source.requestDetails("a", "a-r")).toEqual({ ok: true, value: request });
    expect(await source.requestDetails("a", "nope")).toMatchObject({
      ok: false,
      failure: { code: "not_found" },
    });
    await source.answer("a", "a-r", { kind: "approval", choice: "once" });
    expect(await source.requestDetails("a", "a-r")).toEqual({
      ok: false,
      failure: { message: requestClosedText, code: "request_closed" },
    });
  });

  test("a second answer fails as request_closed and changes nothing", async () => {
    const { source, entry } = needingSource();
    expect(await source.answer("a", "a-r", { kind: "approval", choice: "once" })).toEqual({
      ok: true,
      value: undefined,
    });
    const after = entry();
    expect(await source.answer("a", "a-r", { kind: "approval", choice: "deny" })).toEqual({
      ok: false,
      failure: { message: requestClosedText, code: "request_closed" },
    });
    expect(await source.answer("a", "another", { kind: "approval", choice: "once" })).toMatchObject(
      {
        ok: false,
        failure: { code: "request_closed" },
      },
    );
    expect(entry()).toBe(after);
  });

  test("an answer fails as request_closed when the timeline has no open item for the request", async () => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [needing("a", "approval")],
    });
    expect(await source.answer("a", "a-r", { kind: "approval", choice: "once" })).toMatchObject({
      ok: false,
      failure: { code: "request_closed" },
    });
  });

  test("an answer that does not fit fails as invalid_params and leaves the request open", async () => {
    const { source, entry } = needingSource();
    const before = entry();
    for (const answer of [
      { kind: "trust", trusted: true },
      { kind: "approval", choice: "nope" },
    ] as const) {
      expect(await source.answer("a", "a-r", answer)).toMatchObject({
        ok: false,
        failure: { code: "invalid_params" },
      });
    }
    expect(entry()).toBe(before);
    expect(await source.requestDetails("a", "a-r")).toMatchObject({ ok: true });
  });

  test.each([
    [true, "trusted"],
    [false, "untrusted"],
  ] as const)(
    "answering a trust request with trusted %s sets the project to %s",
    async (trusted, trust) => {
      const context = needingSource("trust");
      await context.source.answer("a", "a-r", { kind: "trust", trusted });
      expect(context.trust()).toBe(trust);
    },
  );

  test("set mode changes the mode in any state, and fails for a mode the agent does not offer", async () => {
    const { source, entry } = needingSource();
    expect(await source.setMode("a", "auto")).toEqual({ ok: true, value: undefined });
    expect(entry()).toMatchObject({ state: "needs-you", mode: "auto" });
    const careful = createMockSource({
      projects: [project("p1")],
      sessions: [session("a", { agent: "sample-careful", mode: "ask", state: "working" })],
    });
    expect(await careful.setMode("a", "auto")).toMatchObject({
      ok: false,
      failure: { code: "mode_unavailable" },
    });
    expect(careful.getState()!.sessions[0]!.mode).toBe("ask");
    expect(await careful.setMode("a", "accept-edits")).toMatchObject({ ok: true });
    expect(careful.getState()!.sessions[0]).toMatchObject({
      state: "working",
      mode: "accept-edits",
    });
  });

  test("set project trust reports the project, and fails for an unknown project", async () => {
    const { source, trust } = needingSource();
    const changes: SourceChange[] = [];
    source.subscribe((change) => changes.push(change));
    expect(await source.setProjectTrust("p1", "untrusted")).toEqual({ ok: true, value: undefined });
    expect(trust()).toBe("untrusted");
    expect(changes[0]!.projects).toEqual([{ ...project("p1"), trust: "untrusted" }]);
    expect(await source.setProjectTrust("nope", "trusted")).toMatchObject({
      ok: false,
      failure: { code: "not_found" },
    });
  });

  test("update settings changes what it names, reports them, and fails when there are none", async () => {
    const { source } = needingSource();
    const changes: SourceChange[] = [];
    source.subscribe((change) => changes.push(change));
    await source.updateSettings({ defaultPermissionMode: "ask" });
    expect(source.getState()!.settings).toEqual({
      newSessionAgent: null,
      titleWriter: null,
      titleApi: null,
      worktreeFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      worktreeIdleDays: 14,
      worktreeSweep: false,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      allowPortForwardStreams: true,
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      onlyHere: [],
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      defaultPermissionMode: "ask",
      defaultProjectTrust: "ask",
      projectsFolder: null,
    });
    await source.updateSettings({ defaultProjectTrust: "trusted" });
    expect(changes.at(-1)!.settings).toEqual({
      newSessionAgent: null,
      titleWriter: null,
      titleApi: null,
      worktreeFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      worktreeIdleDays: 14,
      worktreeSweep: false,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      allowPortForwardStreams: true,
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      onlyHere: [],
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      defaultPermissionMode: "ask",
      defaultProjectTrust: "trusted",
      projectsFolder: null,
    });
    const before = source.getState()!.settings;
    await source.updateSettings({ allowPortForwardStreams: false });
    expect(changes.at(-1)!.settings).toEqual({ ...before, allowPortForwardStreams: false });
    const none = needingSource("approval", null).source;
    expect(none.getState()!.settings).toBeNull();
    expect(await none.updateSettings({ defaultPermissionMode: "ask" })).toMatchObject({
      ok: false,
    });
    expect(none.getState()!.settings).toBeNull();
  });

  describe("starting with a mode", () => {
    const base = { projects: [project("p1")], sessions: [session("a")] };
    const start = (
      source: ReturnType<typeof createMockSource>,
      agent: string,
      mode: null | "auto",
    ) =>
      source.startSession({
        project: "p1",
        agent,
        text: "hi",
        mode,
        model: null,
        thinkingLevel: null,
      });
    const modeOf = (source: ReturnType<typeof createMockSource>, outcome: { session?: string }) =>
      source.getState()!.sessions.find((entry) => entry.id === outcome.session)!;

    test("a given mode is used, and the agent is recorded", async () => {
      const source = createMockSource(base);
      const outcome = await start(source, "sample-ready", "auto");
      expect(modeOf(source, outcome as { session: string })).toMatchObject({
        agent: "sample-ready",
        mode: "auto",
      });
    });

    test("no mode takes the one the default setting gives, or the nearest the agent offers", async () => {
      const source = createMockSource({
        ...base,
        settings: { defaultPermissionMode: "auto", defaultProjectTrust: "ask" },
      });
      expect(
        modeOf(source, (await start(source, "sample-ready", null)) as { session: string }).mode,
      ).toBe("auto");
      expect(
        modeOf(source, (await start(source, "sample-careful", null)) as { session: string }).mode,
      ).toBe("accept-edits");
    });

    test("with no settings the default is full access, and an agent with no modes gets none", async () => {
      const source = createMockSource({ ...base, settings: null });
      expect(
        modeOf(source, (await start(source, "sample-ready", null)) as { session: string }).mode,
      ).toBe("full-access");
      const bare = createMockSource(base, {
        agents: [{ ...sampleAgents[0]!, id: "bare", modes: null }],
      });
      expect(
        modeOf(bare, (await start(bare, "bare", null)) as { session: string }).mode,
      ).toBeNull();
    });

    test("a mode the agent does not offer fails and starts nothing", async () => {
      const source = createMockSource(base);
      expect(await start(source, "sample-careful", "auto")).toMatchObject({
        outcome: "not-started",
        failure: { code: "mode_unavailable" },
      });
      expect(source.getState()!.sessions).toHaveLength(1);
    });
  });
});
