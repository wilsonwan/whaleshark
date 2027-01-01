import { expect, test } from "vite-plus/test";
import {
  archivedEntity,
  connectedState,
  fakeServer,
  flush,
  liveSource,
  result,
  sessionEntity,
} from "../test/server";
import { project, session } from "../test/sessions";
import { createMockSource } from "./mock";
import { createServerSource } from "./server-source";
import { machineSettingsError, projectSettingsError, startFailure } from "./worktree-actions";

const request = {
  project: "p1",
  agent: "fake",
  mode: null,
  model: null,
  thinkingLevel: null,
  text: "message",
};
const base = { kind: "remote", remote: "origin", branch: "main", fetch: false } as const;
const worktree = { branch: "topic", state: "ready" } as const;
const copied = { files: 1, bytes: 5, skippedCount: 1, skipped: [], limit: null };

test.each([
  ["worktrees.bases", { project: "p" }, 45000, "git_unavailable"],
  ["sessions.worktree", { session: "s" }, undefined, "not_found"],
  ["worktrees.check", { session: "s" }, 75000, "git_busy"],
  [
    "worktrees.remove",
    { session: "s", fingerprint: "a".repeat(64), deleteUnpushedBranch: true },
    315000,
    "session_busy",
  ],
  [
    "projects.setWorktreeSettings",
    { project: "p", defaultBase: null },
    undefined,
    "invalid_params",
  ],
  ["settings.update", { worktreeFolder: null }, undefined, "invalid_params"],
] as const)(
  "%s forwards only its parameters and keeps %s",
  async (method, params, timeoutMs, code) => {
    const fake = fakeServer();
    const source = createServerSource(fake.server);
    const call = {
      "worktrees.bases": () => source.listBases("p"),
      "sessions.worktree": () => source.worktreeDetails("s"),
      "worktrees.check": () => source.checkWorktree("s"),
      "worktrees.remove": () => source.removeWorktree("s", "a".repeat(64), true),
      "projects.setWorktreeSettings": () => source.setWorktreeSettings("p", { defaultBase: null }),
      "settings.update": () => source.updateSettings({ worktreeFolder: null }),
    }[method]();
    expect(fake.requests[0]?.method).toBe(method);
    expect(fake.requests[0]?.params).toEqual(params);
    expect(fake.requests[0]?.options).toEqual(timeoutMs ? { timeoutMs } : undefined);
    fake.reply({ outcome: "error", code, message: "Refused" });
    expect(await call).toEqual({ ok: false, failure: { code, message: "Refused" } });
  },
);

test.each([
  ["    " + "😀".repeat(500) + "   ", undefined],
  ["😀".repeat(501), undefined],
  ["hello", " topic "],
] as const)(
  "a worktree start uses the bridge maximum and keeps the copy report %#",
  async (text, branch) => {
    const { source, fake } = await liveSource();
    const start = source.startSession({
      ...request,
      text,
      model: "model",
      attachments: ["a"],
      worktree: { base, branch },
    });
    expect(fake.requests[0]).toMatchObject({
      method: "sessions.start",
      options: { timeoutMs: 600000 },
    });
    expect(fake.requests[0]?.params).toEqual({
      project: "p1",
      agent: "fake",
      model: "model",
      worktree: branch ? { base, branch: "topic" } : { base, hint: text ? "😀".repeat(500) : "" },
    });
    const entity = sessionEntity("s", 2, { worktree });
    fake.changed(1, "e1", 1, 2, [entity]);
    fake.reply(result({ session: entity, copied }));
    await flush();
    expect(fake.requests[0]).toMatchObject({
      method: "sessions.send",
      params: { session: "s", text, attachments: ["a"] },
    });
    fake.reply(
      branch ? result({}) : { outcome: "error", code: "worktree_missing", message: "Gone" },
    );
    expect(await start).toEqual(
      branch
        ? { outcome: "started", session: "s", copied }
        : {
            outcome: "not-sent",
            session: "s",
            copied,
            failure: { message: "Gone", code: "worktree_missing" },
          },
    );
    expect(source.getState()?.sessions[0]?.worktree).toEqual(worktree);
  },
);

test.each([true, false])("preparation is sent only when negotiated (%s)", async (supported) => {
  const { source, fake } = await liveSource({
    state: connectedState(1, "1", supported ? ["worktree-preparation"] : []),
  });
  if (!supported) expect((await source.updateSettings({ prepareWorktrees: true })).ok).toBe(false);
  const preparation = crypto.randomUUID();
  const preparing = source.prepareWorktree("p1", base, preparation);
  if (supported) {
    expect(fake.requests[0]?.params).toEqual({ project: "p1", base, preparation });
    fake.replyTo("worktrees.prepare", result({ accepted: true }));
  }
  await preparing;
  const start = source.startSession({ ...request, worktree: { base, preparation } });
  expect(fake.requests[0]?.params).toEqual({
    project: "p1",
    agent: "fake",
    worktree: { base, hint: request.text, ...(supported && { preparation }) },
  });
  fake.reply({ outcome: "error", code: "git_failed", message: "Failed" });
  await start;
  const released = source.releaseWorktree("p1", preparation);
  if (supported) {
    expect(fake.requests[0]?.params).toEqual({ preparation });
    fake.replyTo("worktrees.release", result({}));
  }
  await released;
  expect(fake.waiting()).toEqual([]);
});

test("an older server never gets a first message in the wrong folder", async () => {
  const { source, fake } = await liveSource({ entities: [sessionEntity("old", 1)] });
  expect(source.getState()?.sessions[0]?.worktree).toBeNull();
  const pending = source.startSession({ ...request, worktree: { base } });
  fake.reply(result({ session: sessionEntity("s", 2) }));
  await flush();
  expect(fake.waiting()).toEqual([]);
  expect(await pending).toMatchObject({
    outcome: "not-sent",
    session: "s",
    failure: { message: expect.stringContaining("without a worktree") },
  });
});
test("archived worktrees and machine settings come from the directory, even before a reply", async () => {
  const settings = {
    kind: "settings",
    id: "machine",
    seq: 1,
    data: { defaultPermissionMode: "auto", defaultProjectTrust: "ask" },
  } as const;
  const { source, fake } = await liveSource({ entities: [settings] });
  expect(source.getState()?.settings).toEqual(settings.data);
  const pending = source.updateSettings({ branchPrefix: "test/" });
  expect(fake.requests[0]?.params).toEqual({ branchPrefix: "test/" });
  const data = { ...settings.data, branchPrefix: "test/", worktreeFolder: "/tmp" };
  fake.changed(1, "e1", 1, 2, [{ ...settings, seq: 2, data }]);
  expect(source.getState()?.settings).toEqual(data);
  fake.reply(result({}));
  expect(await pending).toEqual({ ok: true });
  source.loadArchived();
  fake.replyTo(
    "sessions.archived",
    result({ epoch: "e1", sessions: [archivedEntity("s", 2, 10, { worktree })], next: null }),
  );
  await flush();
  expect(source.getState()?.archived.sessions[0]?.worktree).toEqual(worktree);
});
test("validation counts branch characters, and bytes for paths, patterns and prefixes", () => {
  for (const extra of ["", "a"]) {
    const valid = extra === "";
    expect(!startFailure({ base, branch: "😀".repeat(200) + extra })).toBe(valid);
    expect(!machineSettingsError({ worktreeFolder: "/" + "a".repeat(4095) + extra })).toBe(valid);
    expect(!machineSettingsError({ branchPrefix: "é".repeat(25) + extra })).toBe(valid);
    expect(!projectSettingsError({ copyIgnored: ["é".repeat(100) + extra] })).toBe(valid);
    expect(!projectSettingsError({ copyIgnored: Array<string>(30 + extra.length).fill("a") })).toBe(
      valid,
    );
  }
  for (const worktreeFolder of ["relative", "/a\n"])
    expect(machineSettingsError({ worktreeFolder })).toBeTruthy();
  expect(machineSettingsError({ branchPrefix: "" })).toBeNull();
  expect(machineSettingsError({ branchPrefix: "bad.." })).toBeTruthy();
  for (const pattern of ["", "../a", "**"])
    expect(projectSettingsError({ copyIgnored: [pattern] })).toBeTruthy();
});
test("sample starts use saved settings, and removed sessions keep their details", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  await source.updateSettings({ branchPrefix: "my/" });
  await source.updateSettings({ worktreeFolder: "/work" });
  await source.setWorktreeSettings("p1", { defaultBase: base });
  expect(await source.listBases("p1")).toMatchObject({ value: { default: base } });
  const start = await source.startSession({
    ...request,
    agent: "sample-ready",
    worktree: { base },
  });
  if (start.outcome !== "started") throw new Error(start.failure.message);
  await source.stop(start.session);
  const check = await source.checkWorktree(start.session);
  if (!check.ok) throw new Error(check.failure.message);
  expect(await source.removeWorktree(start.session, check.value.fingerprint, false)).toEqual({
    ok: true,
    value: { removed: true },
  });
  expect(await source.worktreeDetails(start.session)).toMatchObject({
    value: {
      branch: "my/message",
      base: { given: base },
      state: "removed",
      folder: "/work/" + start.session,
    },
  });
});

test.each([null, "large"])(
  "ordinary starts with model %s have no worktree and keep their timeout",
  async (model) => {
    const { source, fake } = await liveSource();
    const start = source.startSession({ ...request, model });
    expect(fake.requests[0]?.options).toEqual(model ? { timeoutMs: 60000 } : undefined);
    expect(fake.requests[0]?.params).toEqual({
      project: "p1",
      agent: "fake",
      ...(model && { model }),
    });
    fake.reply({ outcome: "failure", reason: "timeout" });
    expect(await start).toMatchObject({ outcome: "not-started" });
    expect(fake.waiting()).toEqual([]);
  },
);

test("a lost worktree start reply is not replayed or sent to the next connection", async () => {
  const { source, fake } = await liveSource();
  const start = source.startSession({ ...request, worktree: { base } });
  fake.setState(connectedState(2));
  fake.replyTo("sessions.start", result({ session: sessionEntity("late", 1, { worktree }) }));
  expect(await start).toMatchObject({ outcome: "not-sent", session: "late" });
  expect(fake.waiting()).not.toContain("sessions.send");
  expect(fake.waiting()).not.toContain("sessions.start");
});
test("invalid input is refused before calling the bridge", async () => {
  const { source, fake } = await liveSource();
  expect(await source.updateSettings({ worktreeFolder: "../folder" })).toMatchObject({ ok: false });
  expect(await source.updateSettings({ branchPrefix: ".." })).toMatchObject({ ok: false });
  expect(await source.setWorktreeSettings("p1", { copyIgnored: ["**"] })).toMatchObject({
    ok: false,
  });
  expect(
    await source.setWorktreeSettings("p1", { defaultBase: { kind: "local", branch: "bad name" } }),
  ).toMatchObject({ ok: false });
  expect(
    await source.startSession({ ...request, worktree: { base, branch: "a".repeat(201) } }),
  ).toMatchObject({ outcome: "not-started", failure: { code: "invalid_branch" } });
  expect(
    await source.startSession({
      ...request,
      worktree: { base: { kind: "local", branch: "bad name" } },
    }),
  ).toMatchObject({ outcome: "not-started", failure: { code: "invalid_params" } });
  expect(fake.waiting()).toEqual([]);
});

test("a switch of machine retires worktree requests for the same identifiers", async () => {
  const { source, fake } = await liveSource();
  const results = Promise.all([
    source.listBases("p1"),
    source.checkWorktree("a"),
    source.worktreeDetails("a"),
    source.setWorktreeSettings("p1", { worktreeByDefault: true }),
    source.removeWorktree("a", "a".repeat(64), false),
  ]);
  fake.setState(connectedState(2, "1", [], "elsewhere"));
  for (const reply of await results)
    expect(reply).toMatchObject({
      ok: false,
      failure: { message: expect.stringContaining("lost") },
    });
});

test("sample names use six words, fit forty bytes and distinguish typed names from generated duplicates", async () => {
  const source = createMockSource(
    { projects: [project("p1")], sessions: [] },
    { agent: { reply: () => [], followUp: () => [] } },
  );
  const start = async (text: string, branch?: string) => {
    const result = await source.startSession({
      ...request,
      text,
      agent: "sample-ready",
      worktree: { base, branch },
    });
    if (result.outcome !== "started") return result.failure.code;
    return source.getState()?.sessions.find((session) => session.id === result.session)?.worktree
      ?.branch;
  };
  expect(await start("One two three four five six seven")).toBe(
    "whaleshark/one-two-three-four-five-six",
  );
  expect(await start("!!")).toBe("whaleshark/session");
  expect(await start("!!")).toBe("whaleshark/session-2");
  expect(await start("a".repeat(40))).toBe("whaleshark/" + "a".repeat(40));
  expect(await start("b".repeat(41))).toBe("whaleshark/" + "b".repeat(40));
  expect(await start("first " + "a".repeat(40))).toBe("whaleshark/first");
  expect(await start("hi", "é".repeat(100))).toBe("é".repeat(100));
  expect(await start("hi", "é".repeat(100) + "a")).toBe("invalid_branch");
  expect(await start("hi", "main")).toBe("branch_exists");
  expect(await start("hi", "topic")).toBe("topic");
});

test("a move sends only the opaque id and optional branch, keeps transport failures and never writes the directory", async () => {
  const id = "/" + "🐋".repeat(199);
  const { source, fake } = await liveSource({ entities: [sessionEntity(id, 1)] });
  const before = source.getState();
  const request = source.moveToWorktree(id);
  expect(fake.requests[0]).toMatchObject({
    method: "sessions.moveToWorktree",
    options: { timeoutMs: 600000 },
  });
  expect(fake.requests[0]?.params).toStrictEqual({ session: id });
  const reply = {
    session: sessionEntity(id, 2, { worktree }),
    moved: { paths: 2, untrackedBytes: 17 },
    copied,
    left: { count: 1, paths: ["a"] },
    submodules: { count: 0, paths: [] },
  };
  fake.reply(result(reply));
  expect(await request).toMatchObject({
    ok: true,
    value: { ...reply, session: { id, project: "p1", worktree } },
  });
  expect(source.getState()).toBe(before);
  for (const reason of ["not_connected", "connection_lost", "timeout", "invalid"] as const) {
    const pending = source.moveToWorktree(id, "topic");
    expect(fake.requests[0]?.params).toStrictEqual({ session: id, branch: "topic" });
    fake.reply({ outcome: "failure", reason });
    expect(await pending).toMatchObject({ ok: false, failure: { code: reason } });
  }
  const refused = source.moveToWorktree(id);
  fake.reply({
    outcome: "error",
    code: "session_busy",
    message: "Another project uses this checkout.",
  });
  expect(await refused).toEqual({
    ok: false,
    failure: { code: "session_busy", message: "Another project uses this checkout." },
  });
  const wrong = source.moveToWorktree(id);
  fake.reply(result({ ...reply, session: sessionEntity("b", 2) }));
  expect(await wrong).toMatchObject({ ok: false, failure: { code: "invalid" } });
});

test("cache cleanup sends only the review and session IDs, and reinstall needs both features", async () => {
  const selection = { plan: "review", sessions: ["s"] };
  const { source, fake } = await liveSource({
    state: connectedState(1, "1", ["worktree-cache-cleanup", "worktree-setup"]),
  });
  const clean = source.cleanCaches(selection);
  expect(fake.requests[0]).toMatchObject({ method: "worktrees.cleanCaches", params: selection });
  fake.reply(result({ results: [{ session: "s", outcome: "changed" }] }));
  expect(await clean).toMatchObject({ ok: true, value: { results: [{ outcome: "changed" }] } });
  const read = source.cleanupSetup("s");
  expect(fake.requests[0]).toMatchObject({
    method: "sessions.worktreeSetup",
    params: { session: "s" },
  });
  fake.reply(result({ setup: null, pendingCleanup: "id" }));
  expect(await read).toMatchObject({ ok: true, value: { pendingCleanup: "id" } });
  const run = source.setupAfterCleanup("s", "id");
  expect(fake.requests[0]).toMatchObject({
    method: "sessions.setupAfterCleanup",
    params: { session: "s", cacheCleanup: "id" },
  });
  fake.reply({ outcome: "error", code: "conflict", message: "Already used." });
  expect(await run).toMatchObject({ ok: false, failure: { code: "conflict" } });
  for (const feature of ["worktree-setup", "worktree-cache-cleanup"]) {
    const older = await liveSource({ state: connectedState(1, "1", [feature]) });
    expect((await older.source.setupAfterCleanup("s", "id")).ok).toBe(false);
    expect((await older.source.cleanupSetup("s")).ok).toBe(false);
    if (feature === "worktree-setup")
      expect((await older.source.cleanCaches(selection)).ok).toBe(false);
    expect(older.fake.waiting()).toEqual([]);
  }
});

test("setup is negotiated per connection and terminal reads carry the owning session", async () => {
  const { source, fake } = await liveSource({
    state: connectedState(1, "1", ["worktree-setup", "terminal-read"]),
  });
  const read = source.worktreeSetup("s");
  expect(fake.requests[0]).toMatchObject({
    method: "sessions.worktreeSetup",
    params: { session: "s" },
  });
  fake.reply(result({ setup: null }));
  expect(await read).toEqual({ ok: true, value: null });
  const output = source.readTerminal("s", "terminal");
  expect(fake.requests[0]).toMatchObject({
    method: "terminals.read",
    params: { target: { session: "s" }, terminal: "terminal" },
  });
  fake.reply(result({ lines: ["first", "second"], cut: false }));
  expect(await output).toEqual({ ok: true, value: ["first", "second"] });
  const action = { session: "s", attempt: "a" };
  const cancel = source.cancelWorktreeSetup("s", "a");
  expect(fake.requests[0]).toMatchObject({
    method: "sessions.cancelWorktreeSetup",
    params: action,
  });
  fake.reply(result({ setup: null }));
  await cancel;
  const retry = source.retryWorktreeSetup("s", "a");
  expect(fake.requests[0]).toMatchObject({ method: "sessions.retryWorktreeSetup", params: action });
  fake.reply({ outcome: "error", code: "conflict", message: "Attempt changed." });
  expect(await retry).toMatchObject({ ok: false, failure: { message: "Attempt changed." } });
  const old = await liveSource();
  expect(await old.source.worktreeSetup("s")).toEqual({ ok: true, value: null });
  expect((await old.source.retryWorktreeSetup("s", "a")).ok).toBe(false);
  expect((await old.source.cancelWorktreeSetup("s", "a")).ok).toBe(false);
  expect((await old.source.readTerminal("s", "terminal")).ok).toBe(false);
  expect(old.fake.waiting()).toEqual([]);
});

test.each([true, false])(
  "the editor sends setup only to an announcing server (%s)",
  async (supported) => {
    const features = ["folder-commands", "command-pages"];
    if (supported) features.push("worktree-setup");
    const { source, fake } = await liveSource({ state: connectedState(1, "1", features) });
    const command = { name: "Preview", line: "make preview", page: "http://localhost:3000/" };
    const commands = [{ ...command, setup: true }];
    const expectedCommands = [{ ...command, setup: false }];
    const save = source.setProjectChoices("p", {
      commands: commands.map((row) => ({ ...row, waitForSetup: true, cleanup: true })),
      expectedCommands: expectedCommands.map((row) => ({
        ...row,
        waitForSetup: false,
        cleanup: false,
      })),
    });
    expect(fake.requests[0]?.params).toStrictEqual({
      project: "p",
      commands: supported ? commands : [command],
      expectedCommands: supported ? expectedCommands : [command],
    });
    fake.reply(result({}));
    expect(await save).toEqual({ ok: true, value: undefined });
  },
);
