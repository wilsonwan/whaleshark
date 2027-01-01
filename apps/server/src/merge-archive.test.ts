import { queueRestoreMs, untilWoken, type ArchiveAfterMerge } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { MergeArchive } from "./merge-archive.ts";
import type { NewPullLink } from "./link-store.ts";
import { setup, projectId, tick } from "./sessions-test-support.ts";

const day = 86400000;
function scene(
  context = setup(),
  session = context.sessions.start({ project: projectId, agent: "test" }).session.id,
) {
  const { sessions, clock, db } = context;
  const link = (
    number: number,
    state: NewPullLink["pullRequest"]["state"] = "merged",
    target = session,
  ) =>
    sessions.saveLinks(
      target,
      {
        pulls: [
          {
            forge: "github",
            repository: { host: "github.com", owner: "harbor", name: "garden" },
            linkedAt: clock.time,
            pullRequest: {
              number,
              state,
              head: "branch",
              base: "main",
              headCommit: "a".repeat(40),
              linkedBy: "tool",
              title: "Fix",
              url: null,
              checkedAt: clock.time,
              checks: {
                summary: "none",
                counts: { failed: 0, passed: 0, pending: 0, skipped: 0 },
                items: [],
                truncated: false,
              },
            },
          },
        ],
      },
      "named",
    );
  const unlink = (number: number) =>
    sessions.removeLink(session, "pullRequest", {
      forge: "github",
      repository: { host: "github.com", owner: "harbor", name: "garden" },
      number,
    });
  let choice: ArchiveAfterMerge = "off";
  const settings = {
    archiveInactive: false,
    archiveIdleDays: 7,
    archiveKeepPullRequests: false,
    archiveOnClose: false,
  };
  const refresh = vi.fn<(session: string) => void>();
  const worker = new MergeArchive({
    db,
    clock,
    sessions,
    settings: () => ({ ...settings, archiveAfterMerge: choice }),
    refresh,
    fail: (error) => {
      throw error;
    },
  });
  sessions.onArchiveChange = () => worker.changed();
  worker.start();
  const check = (value = choice) => {
    choice = value;
    worker.changed();
    clock.advance(0);
    return sessions.read({ sessions: [session] }).sessions[0]?.data.archivedAt != null;
  };
  return { ...context, settings, worker, session, link, unlink, check, refresh };
}

test("only all merged pulls qualify and the usual archive lists the session", () => {
  const { check, link, session, sessions } = scene();
  expect(check("now")).toBe(false);
  link(1);
  for (const state of ["draft", "open", "closed"] as const) {
    link(2, state);
    expect(check()).toBe(false);
  }
  link(2);
  expect(check()).toBe(true);
  expect(sessions.archivedPage({}).sessions.map((row) => row.id)).toContain(session);
});

test("session changes share four pull refreshes per minute and still act on a merge", () => {
  const { sessions, session, clock, link, check, refresh } = scene();
  link(1, "open");
  for (let number = 2; number <= 20; number++) {
    const other = sessions.start({ project: projectId, agent: "test" }).session.id;
    link(number, "open", other);
  }
  clock.jump(day);
  check("now");
  expect(refresh).toHaveBeenCalledTimes(4);
  for (let i = 0; i < 4; i++) {
    sessions.rename({ session, title: "Title " + i });
    clock.advance(0);
  }
  expect(refresh).toHaveBeenCalledTimes(4);
  link(1);
  clock.advance(0);
  expect(sessions.isArchived(session)).toBe(true);
  clock.advance(59_999);
  expect(refresh).toHaveBeenCalledTimes(4);
  clock.advance(1);
  expect(refresh).toHaveBeenCalledTimes(8);
  expect(new Set(refresh.mock.calls.map(([id]) => id)).size).toBe(8);
});

test("off and shutdown stop polling and archiving", () => {
  const { link, check, worker, clock, session, refresh } = scene();
  link(1, "open");
  clock.jump(day);
  expect(check()).toBe(false);
  expect(refresh).not.toHaveBeenCalled();
  check("now");
  expect(refresh).toHaveBeenCalledWith(session);
  worker.close();
  link(1);
  expect(check()).toBe(false);
  worker.start();
  expect(check()).toBe(true);
});

test.each(["day", "week"] as const)(
  "a %s from the last activity, unchanged by reading the merge again",
  async (choice) => {
    const { clock, check, link, sessions, session, report } = scene();
    link(1);
    clock.jump(1000);
    sessions.send({ session, text: "Check this" });
    await tick();
    clock.jump(500);
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    clock.jump((choice === "day" ? 1 : 7) * day - 1);
    link(1);
    expect(check(choice)).toBe(false);
    clock.jump(1);
    expect(check()).toBe(true);
  },
);

test("working, asking and queued sessions stay, even after an interrupted turn", async () => {
  const { check, link, sessions, session, report } = scene();
  sessions.send({ session, text: "Review" });
  await tick();
  link(1);
  expect(check("now")).toBe(false);
  report({
    type: "request",
    key: "approve",
    details: {
      kind: "approval",
      title: "Run",
      reason: null,
      subject: { kind: "command", command: "make" },
      choices: [
        { id: "yes", label: "Allow", allows: true },
        { id: "no", label: "Deny", allows: false },
      ],
    },
  });
  expect(check()).toBe(false);
  sessions.send({ session, text: "Then test", delivery: "queue" });
  const stopping = sessions.stop({ session });
  report({ type: "turn-ended", outcome: "interrupted" });
  await stopping;
  await tick();
  expect(sessions.queue({ session }).entries).toHaveLength(1);
  expect(check()).toBe(false);
});

test("pins, unsent messages on either device and an automation each protect the session", () => {
  const { session, sessions, worker, check, link, db } = scene();
  link(1);
  sessions.pin({ session, pinned: true });
  expect(check("now")).toBe(false);
  sessions.pin({ session, pinned: false });
  for (const device of ["phone", "desktop"]) worker.unsent({ device, sessions: [session] });
  worker.unsent({ device: "phone", sessions: [] });
  expect(check()).toBe(false);
  worker.unsent({ device: "desktop", sessions: [] });
  db.prepare("INSERT INTO schedules(id,definition,enabled,updated_at) VALUES('one',?,1,1)").run(
    JSON.stringify({ target: { kind: "self", session } }),
  );
  expect(check()).toBe(false);
  db.exec("UPDATE schedules SET enabled=0");
  expect(check()).toBe(true);
});

test("the project keeps its own sessions", () => {
  const { db, session, link, check } = scene();
  link(1);
  db.exec(
    "INSERT INTO missions(id,definition,state,seen_at,told_at,created,updated) VALUES('m','{}','active',0,0,0,0)",
  );
  db.prepare("INSERT INTO mission_sessions(session,mission,state) VALUES(?,'m','working')").run(
    session,
  );
  expect(check("now")).toBe(false);
});

test("a manual restore keeps the session visible until another merge", async () => {
  const { sessions, session, link, check, clock } = scene();
  link(1);
  expect(check("now")).toBe(true);
  await sessions.archive({ session, archived: false });
  link(1);
  clock.advance(3 * 60_000);
  expect(sessions.isArchived(session)).toBe(false);
  link(2);
  expect(check()).toBe(true);
});

test("unlinking an open pull keeps a manually restored session visible", async () => {
  const { sessions, session, link, unlink, check } = scene();
  link(1);
  expect(check("now")).toBe(true);
  await sessions.archive({ session, archived: false });
  link(2, "open");
  unlink(2);
  expect(check()).toBe(false);
});

test("a manual restore protects a merge even with another pull open", async () => {
  const { sessions, session, link, unlink, check } = scene();
  link(1);
  link(2, "open");
  await sessions.archive({ session, archived: true });
  await sessions.archive({ session, archived: false });
  unlink(2);
  expect(check("now")).toBe(false);
});

test("undoing an unlink after a manual restore keeps the same merge protected", async () => {
  const { sessions, session, link, unlink, check } = scene();
  link(1);
  expect(check("now")).toBe(true);
  await sessions.archive({ session, archived: false });
  unlink(1);
  link(1);
  expect(check()).toBe(false);
  link(2);
  expect(check()).toBe(true);
});

test("a new merge in a child lets the restored tree archive again", async () => {
  const { sessions, session, link, check, db } = scene();
  const child = sessions.start({ project: projectId, agent: "test" }).session.id;
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  link(1);
  expect(check("now")).toBe(true);
  await sessions.archive({ session, archived: false });
  expect(check()).toBe(false);
  expect(sessions.isArchived(child)).toBe(false);
  link(2, "open", child);
  expect(check()).toBe(false);
  link(2, "merged", child);
  expect(check()).toBe(true);
  expect(sessions.isArchived(child)).toBe(true);
});

test.each([true, false])(
  "writing after restore keeps a session across restarts (explicit restore %s)",
  async (explicit) => {
    const { sessions, session, link, check, report, db, clock, worker } = scene();
    link(1);
    expect(check("now")).toBe(true);
    if (explicit) await sessions.archive({ session, archived: false });
    sessions.send({ session, text: "Another change" });
    await tick();
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    worker.close();
    await sessions.close();
    const next = setup({ db, clock });
    clock.jump(10 * day);
    const archive = new MergeArchive({
      db,
      clock,
      sessions: next.sessions,
      settings: () => ({ archiveAfterMerge: "now" }),
      refresh: vi.fn(),
      fail: (error) => {
        throw error;
      },
    });
    archive.start();
    clock.advance(0);
    expect(
      next.sessions.read({ sessions: [session] }).sessions[0]?.data.archivedAt,
    ).not.toBeTruthy();
  },
);

test("a hold keeps a session working and a later notice restarts the day", () => {
  const { sessions, clock, session, link, check } = scene();
  link(1);
  sessions.setHold(session, { reason: "Waiting", until: clock.time + day });
  expect(check("now")).toBe(false);
  clock.jump(200);
  sessions.setHold(session, undefined);
  clock.jump(day - 1);
  expect(check("day")).toBe(false);
  sessions.addNotice(session, "Finished the build");
  clock.jump(day - 1);
  expect(check()).toBe(false);
  clock.jump(1);
  expect(check()).toBe(true);
});

test("messages written offline bring back only the automatic archive", async () => {
  const { session, sessions, check, link, worker } = scene();
  link(1);
  expect(check("now")).toBe(true);
  worker.unsent({ device: "phone", sessions: [session] });
  expect(sessions.isArchived(session)).toBe(false);
  worker.unsent({ device: "phone", sessions: [] });
  expect(check()).toBe(true);
  worker.unsent({ device: "phone", sessions: [session] });
  await sessions.archive({ session, archived: true });
  worker.unsent({ device: "phone", sessions: [session] });
  expect(sessions.isArchived(session)).toBe(true);
});

test("the wait starts at the last merge even after a week of silence", () => {
  const { clock, link, check } = scene();
  link(1);
  link(2, "open");
  clock.jump(8 * day);
  link(2);
  expect(check("day")).toBe(false);
  clock.jump(day);
  expect(check()).toBe(true);
});

test("background work protects a finished turn and starts the wait over when it ends", async () => {
  const { sessions, session, clock, report, link, check } = scene();
  sessions.send({ session, text: "Build" });
  await tick();
  report({
    type: "background",
    works: [{ key: "job", kind: "command", text: "Build", since: clock.time }],
  });
  report({ type: "turn-ended", outcome: "done" });
  await tick();
  link(1);
  expect(check("now")).toBe(false);
  clock.jump(1000);
  report({ type: "background", works: [] });
  clock.jump(day - 1);
  expect(check("day")).toBe(false);
  clock.jump(1);
  expect(check()).toBe(true);
});

test("a new merged link restarts the delay even if the others merged days ago", () => {
  const { link, clock, check } = scene();
  link(1);
  clock.jump(3 * day);
  link(2);
  expect(check("day")).toBe(false);
  clock.jump(day);
  link(2);
  expect(check()).toBe(true);
});

test("clearing a draft in a child without a pull request restarts the parent’s wait", () => {
  const { session, sessions, db, link, clock, check, worker } = scene();
  const child = sessions.start({ project: projectId, agent: "test" }).session.id;
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  link(1);
  worker.unsent({ device: "phone", sessions: [child] });
  clock.jump(3 * day);
  expect(check("day")).toBe(false);
  worker.unsent({ device: "phone", sessions: [] });
  expect(check()).toBe(false);
  clock.jump(day);
  expect(check()).toBe(true);
});

test("a child merge restarts the delay for the tree", () => {
  const { session, sessions, db, link, clock, check } = scene();
  const child = sessions.start({ project: projectId, agent: "test" }).session.id;
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  link(1);
  link(2, "open", child);
  clock.jump(3 * day);
  link(2, "merged", child);
  expect(check("day")).toBe(false);
  clock.jump(day);
  expect(check()).toBe(true);
  expect(sessions.isArchived(child)).toBe(true);
});

test.each(["now", "day"] as const)(
  "removing the last queued message protects undo and restarts the wait (%s)",
  async (choice) => {
    const { session, sessions, link, clock, report, check } = scene();
    sessions.send({ session, text: "Build" });
    await tick();
    sessions.send({ session, text: "Check", delivery: "queue" });
    const stop = sessions.stop({ session });
    report({ type: "turn-ended", outcome: "interrupted" });
    await stop;
    link(1);
    clock.jump(3 * day);
    sessions.unqueue({ session, entry: sessions.queue({ session }).entries[0]!.id });
    clock.advance(queueRestoreMs);
    expect(check(choice)).toBe(false);
    clock.advance(1);
    expect(check()).toBe(choice === "now");
    if (choice === "day") {
      clock.jump(day - queueRestoreMs - 1);
      expect(check()).toBe(true);
    }
  },
);

test("a draft cleared after a merge saved before upgrade restarts the wait", () => {
  const { session, worker, db, clock, check, link } = scene();
  link(1);
  db.prepare("DELETE FROM settings WHERE name=?").run("merged/" + session);
  clock.jump(3 * day);
  worker.unsent({ device: "phone", sessions: [session] });
  worker.unsent({ device: "phone", sessions: [] });
  expect(check("day")).toBe(false);
  clock.jump(day);
  expect(check()).toBe(true);
});

test("an offline child draft brings back the automatically archived group only", async () => {
  const { session, sessions, worker, db, check, link } = scene();
  const child = sessions.start({ project: projectId, agent: "test" }).session.id;
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  link(1);
  expect(check("now")).toBe(true);
  expect(sessions.isArchived(child)).toBe(true);
  worker.unsent({ device: "phone", sessions: [child] });
  expect(sessions.isArchived(session)).toBe(false);
  expect(sessions.isArchived(child)).toBe(false);
  await sessions.archive({ session, archived: true });
  worker.unsent({ device: "phone", sessions: [child] });
  expect(sessions.isArchived(session)).toBe(true);
  expect(sessions.isArchived(child)).toBe(true);
});

test("preview and startup count a tree once at the exact day since its last answer", async () => {
  const { session, sessions, clock, db, worker, report, settings } = scene();
  const child = sessions.start({ project: projectId, agent: "test" }).session.id;
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  clock.jump(day);
  sessions.send({ session: child, text: "Review" });
  await tick();
  clock.jump(1000);
  report({ type: "turn-ended", outcome: "done" });
  await tick();
  settings.archiveInactive = true;
  clock.jump(7 * day - 1);
  expect(worker.preview(settings).count).toBe(0);
  clock.jump(1);
  sessions.markRead({ session: child });
  expect(worker.preview(settings).count).toBe(1);
  expect(sessions.isArchived(session)).toBe(false);
  worker.close();
  await sessions.close();
  const next = setup({ clock, db });
  const restarted = new MergeArchive({
    db,
    clock,
    sessions: next.sessions,
    settings: () => settings,
    refresh: vi.fn(),
    fail: (e) => {
      throw e;
    },
  });
  restarted.start();
  clock.advance(0);
  expect(next.sessions.isArchived(child)).toBe(true);
  restarted.unsent({ device: "phone", sessions: [child] });
  expect(next.sessions.isArchived(session)).toBe(false);
  expect(restarted.preview(settings).count).toBe(0);
  restarted.close();
  await next.sessions.close();
});

test("child pins, snoozes, device drafts and exemptions protect every rule across restart", async () => {
  const { session, sessions, clock, db, worker, settings, link, check } = scene();
  const child = sessions.start({ project: projectId, agent: "test" }).session.id;
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  link(1);
  clock.jump(8 * day);
  settings.archiveInactive = true;
  sessions.pin({ session: child, pinned: true });
  expect(worker.preview(settings).count).toBe(0);
  sessions.pin({ session: child, pinned: false });
  sessions.snooze({ session: child, until: clock.time + day });
  expect(check("now")).toBe(false);
  sessions.snooze({ session: child, until: null });
  worker.unsent({ device: "desktop", sessions: [child] });
  expect(worker.preview(settings).count).toBe(0);
  worker.unsent({ device: "desktop", sessions: [] });
  sessions.setAutoArchive({ session: child, neverAutoArchive: true });
  clock.jump(8 * day);
  expect(check()).toBe(false);
  settings.archiveOnClose = true;
  link(2, "closed", child);
  expect(check()).toBe(false);
  await sessions.archive({ session, archived: true });
  expect(
    sessions.archivedPage({}).sessions.find((row) => row.id === child)?.data.neverAutoArchive,
  ).toBe(true);
  await sessions.archive({ session, archived: false });
  worker.close();
  await sessions.close();
  const next = setup({ db, clock });
  const restarted = new MergeArchive({
    db,
    clock,
    sessions: next.sessions,
    settings: () => ({ ...settings, archiveAfterMerge: "now" }),
    refresh: vi.fn(),
    fail: (e) => {
      throw e;
    },
  });
  clock.jump(8 * day);
  restarted.start();
  clock.advance(0);
  expect(next.sessions.isArchived(session)).toBe(false);
  expect(restarted.preview(settings).count).toBe(0);
  next.sessions.setAutoArchive({ session: child, neverAutoArchive: false });
  expect(restarted.preview(settings).count).toBe(1);
  restarted.close();
  await next.sessions.close();
});

test("closed and merged links can finish together and unarchive starts a fresh idle interval", async () => {
  const { session, sessions, clock, settings, check, worker, link } = scene();
  settings.archiveInactive = true;
  settings.archiveKeepPullRequests = true;
  link(1, "closed");
  link(2, "merged");
  clock.jump(10 * day);
  expect(check("now")).toBe(false);
  expect(worker.preview(settings).count).toBe(0);
  settings.archiveOnClose = true;
  for (const state of ["open", "draft"] as const) {
    link(3, state);
    expect(check()).toBe(false);
  }
  link(3, "closed");
  expect(check()).toBe(true);
  await sessions.archive({ session, archived: false });
  link(3, "closed");
  settings.archiveKeepPullRequests = false;
  clock.jump(7 * day - 1);
  expect(check()).toBe(false);
  clock.jump(1);
  expect(worker.preview(settings).count).toBe(1);
  expect(check()).toBe(true);
});

test.each([false, true])(
  "a timed wake starts a full idle interval for preview and archive (keep pulls %s)",
  (keepPulls) => {
    const { sessions, session, clock, worker, settings, check } = scene();
    settings.archiveInactive = true;
    settings.archiveKeepPullRequests = keepPulls;
    sessions.snooze({ session, until: clock.now() + 10 * day });
    clock.jump(10 * day - 60_000);
    expect(check()).toBe(false);
    clock.advance(60_000);
    expect(sessions.isArchived(session)).toBe(false);
    clock.jump(7 * day - 1);
    expect(worker.preview(settings).count).toBe(0);
    expect(check()).toBe(false);
    clock.jump(1);
    expect(worker.preview(settings).count).toBe(1);
    expect(check()).toBe(true);
  },
);

test.each([
  { kind: "subagent", offline: false },
  { kind: "subagent", offline: true },
  { kind: "automation run", offline: false },
  { kind: "automation run", offline: true },
])(
  "waking a snoozed $kind restarts inactivity for its group without a Back marker (offline $offline)",
  async ({ kind, offline }) => {
    const first = setup();
    const { db, clock } = first;
    const start = () => first.sessions.start({ project: projectId, agent: "test" }).session.id;
    const root = start();
    const target = kind === "subagent" ? start() : root;
    if (kind === "subagent")
      db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(root, target);
    else db.prepare("UPDATE sessions SET schedule_id='nightly' WHERE id=?").run(target);
    first.sessions.snooze({ session: target, until: clock.now() + 10 * day });
    await first.sessions.close();
    clock.jump(offline ? 11 * day : 10 * day - 60_000);
    const { sessions, worker, settings, check, directory } = scene(setup({ db, clock }), root);
    settings.archiveInactive = true;
    if (!offline) {
      expect(check()).toBe(false);
      clock.advance(60_000);
    }
    expect(worker.preview(settings).count).toBe(0);
    expect(check()).toBe(false);
    const data = directory.get("session", target)?.data;
    expect(data).toMatchObject({ snoozedUntil: null, unread: false });
    expect(data).not.toHaveProperty("wokeAt");
    clock.jump(7 * day - 1);
    expect(worker.preview(settings).count).toBe(0);
    expect(check()).toBe(false);
    clock.jump(1);
    expect(worker.preview(settings).count).toBe(1);
    expect(check()).toBe(true);
    expect(sessions.isArchived(target)).toBe(true);
  },
);

test.each(["timed", "indefinite"])(
  "Wake now starts a full idle interval for preview and archive after snoozing (%s)",
  (kind) => {
    const { sessions, session, clock, worker, settings, check } = scene();
    settings.archiveInactive = true;
    sessions.snooze({ session, until: kind === "timed" ? clock.now() + 20 * day : untilWoken });
    clock.jump(10 * day);
    expect(check()).toBe(false);
    sessions.snooze({ session, until: null });
    expect.soft(worker.preview(settings).count).toBe(0);
    clock.advance(0);
    expect(sessions.isArchived(session)).toBe(false);
    clock.jump(7 * day - 1);
    expect(worker.preview(settings).count).toBe(0);
    expect(check()).toBe(false);
    clock.jump(1);
    expect(worker.preview(settings).count).toBe(1);
    expect(check()).toBe(true);
  },
);

test("Wake now leaves the existing wait after a merge alone", () => {
  const { sessions, session, clock, link, check } = scene();
  link(1);
  sessions.snooze({ session, until: untilWoken });
  clock.jump(day);
  expect(check("day")).toBe(false);
  sessions.snooze({ session, until: null });
  expect(check()).toBe(true);
});

test("refreshing a pull does not restart inactivity", () => {
  const { clock, settings, link, check } = scene();
  settings.archiveInactive = true;
  clock.jump(7 * day);
  link(1, "open");
  expect(check()).toBe(true);
});
