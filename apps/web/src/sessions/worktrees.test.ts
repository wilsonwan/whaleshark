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
import { project, session, T0 } from "../test/sessions";
import { createMockSource } from "./mock";
import { sampleSet } from "./sample";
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
  ["worktrees.bases", { project: "p" }, 45000, "not_a_repository"],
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
  ["", undefined],
  ["😀".repeat(500), undefined],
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
  fake.setState(connectedState(2));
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
test("sample projects, checks and session states include clean, changed and non-repository examples", async () => {
  const sample = sampleSet(T0);
  const source = createMockSource({ ...sample, scripts: [] });
  const lists = await Promise.all(sample.projects.map((p) => source.listBases(p.id)));
  expect(lists.filter((l) => !l.ok)).toMatchObject([{ failure: { code: "not_a_repository" } }]);
  expect(lists.filter((l) => l.ok)).toHaveLength(sample.projects.length - 1);
  expect(new Set(sample.sessions.map((s) => s.worktree?.state))).toEqual(
    new Set(["ready", "missing", "removed", undefined]),
  );
  const reports = await Promise.all(
    sample.sessions
      .filter((s) => s.worktree?.state === "ready")
      .map((s) => source.checkWorktree(s.id)),
  );
  expect(reports.map((r) => r.ok && r.value.changed.count)).toEqual(expect.arrayContaining([0, 1]));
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
