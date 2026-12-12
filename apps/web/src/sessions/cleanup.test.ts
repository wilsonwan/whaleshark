import { expect, test, vi } from "vite-plus/test";
import { readOutcome } from "../desktop/server";
import { plan, proposal } from "../test/cleanup";
import {
  archivedEntity,
  connectedState,
  flush,
  liveSource,
  result,
  sessionEntity,
} from "../test/server";
import { T0 } from "../test/sessions";
import { createMockSource } from "./mock";
import { sampleSet } from "./sample";

test("the bridge checks the full cleanup plan, results and error bounds", () => {
  const session = "🐋".repeat(200);
  const item = {
    ...proposal(session),
    branch: "a".repeat(255),
    folder: "/" + "f".repeat(4095),
    evidence: { kind: "git", ref: "r".repeat(524) },
    branchKept: true,
    unpushed: {
      count: 1000,
      more: true,
      commits: Array.from({ length: 10 }, (_, i) => ({
        id: "a".repeat(7) + i,
        subject: "🐋".repeat(200),
      })),
    },
  };
  const skip = { session: "skip", branch: "fix", reason: "check_failed", message: "x".repeat(200) };
  const full = {
    ...plan,
    plan: session,
    proposed: [item],
    skipped: [skip],
    skippedCount: 1234,
    forge: "unreachable",
    forgeMessage: "w".repeat(500),
  };
  const wire = { outcome: "result", connection: 1, machine: "local" };
  const check = (change: object) =>
    readOutcome("worktrees.cleanupPlan", { ...wire, result: { ...full, ...change } });
  expect(check({})).toMatchObject({ outcome: "result", result: full });
  for (const change of [
    { plan: session + "x" },
    { forgeMessage: full.forgeMessage + "!" },
    { skipped: [{ ...skip, message: skip.message + "!" }] },
    ...[
      { session: session + "x" },
      { branch: item.branch + "b" },
      { folder: item.folder + "f" },
      { evidence: { kind: "git", ref: item.evidence.ref + "r" } },
      {
        unpushed: {
          ...item.unpushed,
          commits: [...item.unpushed.commits, item.unpushed.commits[0]],
        },
      },
      { unpushed: { ...item.unpushed, commits: [{ id: "aaaaaaa", subject: "🐋".repeat(201) }] } },
    ].map((fields) => ({ proposed: [{ ...item, ...fields }] })),
  ])
    expect(check(change)).toEqual({ outcome: "failure", reason: "invalid" });
  const refusal = (message: string) =>
    readOutcome("worktrees.cleanUp", {
      ...wire,
      result: { results: [{ session, outcome: "refused", code: "busy", message }] },
    });
  expect(refusal("x".repeat(500)).outcome).toBe("result");
  expect(refusal("x".repeat(501)).outcome).toBe("failure");
  for (const method of ["worktrees.cleanupPlan", "worktrees.cleanUp"] as const)
    expect(
      readOutcome(method, { ...wire, outcome: "error", code: "busy", message: session.repeat(11) }),
    ).toMatchObject({ message: session.repeat(10) });
});

test("100 proposals and 500 skips use serial batches for missing names without retaining or opening the archive", async () => {
  const { source, fake } = await liveSource({ entities: [sessionEntity("0", 1)] });
  const before = source.getState();
  const proposed = Array.from({ length: 100 }, (_, i) => proposal(String(i)));
  const skipped = Array.from({ length: 500 }, (_, i) => ({
    session: String(i + 100),
    branch: "skipped",
    reason: "working",
    message: "Working",
  }));
  const response = { ...plan, proposed, skipped, skippedCount: 912 };
  const wire = { machine: "local", connection: 1, outcome: "result", result: response };
  const pending = source.cleanupPlan();
  expect(fake.requests).toMatchObject([
    { method: "worktrees.cleanupPlan", params: {}, options: { timeoutMs: 330000 } },
  ]);
  fake.reply(readOutcome("worktrees.cleanupPlan", wire));
  const ids = Array.from({ length: 599 }, (_, i) => String(i + 1));
  while (ids.length) {
    await flush();
    const sessions = ids.splice(0, 100);
    expect(fake.requests).toMatchObject([{ method: "sessions.get", params: { sessions } }]);
    fake.reply(
      result({
        epoch: "e1",
        sessions: sessions.slice(1).map((id) => archivedEntity(id, 1, 1)),
        missing: [sessions[0]],
      }),
    );
  }
  const reply = await pending;
  if (!reply.ok) throw new Error(reply.failure.message);
  expect(reply.value.names?.size).toBe(593);
  expect(reply.value.names?.get("599")).toEqual({ project: "p1", title: "Title 599" });
  expect(reply.value.names?.has("1")).toBe(false);
  expect(source.getState()).toBe(before);
  expect(fake.waiting()).toEqual([]);
  for (const overflow of [
    { proposed: [...proposed, proposal("extra")] },
    { skipped: [...skipped, skipped[0]] },
  ])
    expect(
      readOutcome("worktrees.cleanupPlan", { ...wire, result: { ...response, ...overflow } })
        .outcome,
    ).toBe("failure");
  const remove = proposed.map((item) => item.session);
  const selection = { plan: plan.plan, remove, deleteBranches: [] };
  const removing = source.cleanUp(selection);
  expect(fake.requests).toMatchObject([
    { method: "worktrees.cleanUp", params: selection, options: { timeoutMs: 600000 } },
  ]);
  fake.reply(result({ results: remove.map((session) => ({ session, outcome: "changed" })) }));
  expect(await removing).toMatchObject({ ok: true });
});

test.each(["stale", "failure", "cancel", "switch"])(
  "a %s name lookup never populates the directory or starts another batch",
  async (mode) => {
    const { source, fake } = await liveSource();
    const controller = new AbortController();
    const pending = source.cleanupPlan(controller.signal);
    fake.reply(
      result({
        ...plan,
        skipped: Array.from({ length: 102 }, (_, i) => ({
          session: i === 0 ? "a" : String(i),
          branch: "b",
          reason: "working",
          message: "Working",
        })),
      }),
    );
    await flush();
    expect(fake.requests[0]?.params).toEqual({
      sessions: ["a", ...Array.from({ length: 99 }, (_, i) => String(i + 1))],
    });
    if (mode === "switch") fake.setState(connectedState(2, "1", [], "other"));
    if (mode === "cancel") controller.abort();
    fake.replyTo(
      "sessions.get",
      mode === "failure"
        ? { outcome: "failure", reason: "timeout" }
        : result({
            epoch: mode === "stale" ? "other" : "e1",
            sessions: [archivedEntity("a", 1, 1)],
            missing: [],
          }),
    );
    const reply = await pending;
    if (mode === "switch") expect(reply.ok).toBe(false);
    else if (mode !== "cancel") {
      if (!reply.ok) throw new Error(reply.failure.message);
      expect(reply.value.names?.size).toBe(0);
      expect(reply.value.proposed).toEqual(plan.proposed);
    }
    expect(source.getState()?.sessions ?? []).toEqual([]);
    expect(fake.waiting()).not.toContain("sessions.get");
  },
);

test.each([true, false])(
  "sample plans honour selection, keep history and delete a kept branch only with consent (%s)",
  async (deleting) => {
    const sample = sampleSet(T0);
    const source = createMockSource({ ...sample, scripts: [] });
    await source.updateSettings({ worktreeIdleDays: 25 });
    const review = await source.cleanupPlan();
    if (!review.ok) throw new Error(review.failure.message);
    expect(review.value).toMatchObject({
      idleDays: 25,
      proposed: [{ why: "merged" }, { why: "merged" }, { why: "idle", branchKept: true }],
    });
    expect(review.value.skipped).toHaveLength(2);
    const selection = {
      plan: review.value.plan,
      remove: ["s13", "s25"],
      deleteBranches: deleting ? ["s25"] : [],
    };
    const publish = vi.fn();
    source.subscribe(publish);
    await source.searchArchived("legacy");
    publish.mockClear();
    expect(await source.cleanUp(selection)).toMatchObject({
      value: {
        results: [
          { session: "s13", outcome: "changed" },
          { session: "s25", outcome: "removed", branchDeleted: deleting },
        ],
      },
    });
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        sessions: [
          expect.objectContaining({
            id: "s25",
            worktree: { state: "removed", branch: "ws/legacy" },
          }),
        ],
      }),
    );
    expect(await source.worktreeDetails("s06")).toMatchObject({ value: { state: "ready" } });
    expect(await source.worktreeDetails("s13")).toMatchObject({ value: { state: "missing" } });
    expect(await source.cleanUp(selection)).toMatchObject({
      ok: false,
      failure: { code: "invalid_params" },
    });
    expect(await source.cleanupPlan()).toMatchObject({
      value: { proposed: [{ session: "s06" }, { session: "s13" }] },
    });
  },
);
