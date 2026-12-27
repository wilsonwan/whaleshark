import { mkdirSync, renameSync, symlinkSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { testAdapter } from "./test-sessions.ts";
import { git, initRepository } from "./git-test-support.ts";
import {
  head,
  open,
  root,
  repo,
  env,
  useWorktreeScene,
  inProject,
} from "./session-worktrees-test-support.ts";

useWorktreeScene();

test("a renamed repository keeps its sessions and repairs its marked worktrees", async () => {
  const scene = await open();
  const session = await inProject(scene);
  await scene.turnDone(session);
  const first = await scene.start();
  const second = await scene.start();
  const { folder } = await scene.details(second);
  renameSync(folder, folder + "-gone");
  const path = join(root, "new");
  renameSync(repo, path);
  expect(await scene.call("projects.relocate", { project: scene.project, path })).toEqual({
    warning: "",
    confirm: "",
    missing: [{ folder }],
  });
  await scene.turnDone(session, "continue");
  expect(scene.agent.last().options.folder).toBe(path);
  await scene.turnDone(first);
  expect(scene.agent.last().options.folder).toBe((await scene.details(first)).folder);
});

test.each([false, true])(
  "relocation reopens a worktree and its side chat only if trust changes (trust reset: %s)",
  async (reset) => {
    const program = testAdapter("other");
    const { call, project, db } = await open({
      grant: true,
      writer: { ...program.adapter, tools: "http", copies: true, onlyTools: true },
    });
    const {
      session: { id: session },
    } = await call("sessions.start", {
      project,
      agent: "other",
      worktree: { base: { kind: "current" }, branch: "notes" },
    });
    await call("sessions.send", { session, text: "start" });
    await vi.waitFor(() => expect(program.last().turns).toHaveLength(1));
    program.report({ type: "reference", reference: "main" });
    program.report({ type: "turn-ended", outcome: "done" });
    await call("sideChats.open", { session });
    await vi.waitFor(() => expect(program.opened).toHaveLength(2));
    const path = join(root, "new");
    renameSync(repo, path);
    if (reset) db.prepare("DELETE FROM settings WHERE name=?").run("projectIdentity/" + project);
    const review = await call("projects.relocate", { project, path });
    if (reset) await call("projects.relocate", { project, path, confirm: review.confirm });
    expect(program.opened.map((entry) => entry.closes)).toEqual(reset ? [1, 1] : [0, 0]);
  },
);

test("a different Git repository needs a yes for that place and refuses another added folder", async () => {
  const scene = await open();
  const path = join(root, "other");
  initRepository(env, path);
  const move = (to: string, confirm?: string) =>
    scene.call("projects.relocate", {
      project: scene.project,
      path: to,
      ...(confirm && { confirm }),
    });
  await expect(move(path)).rejects.toMatchObject({ code: "not_allowed" });
  renameSync(repo, repo + "-old");
  const review = await move(path);
  expect(review.warning).toContain("no first commit");
  expect(scene.db.prepare("SELECT path FROM projects").get()?.path).toBe(repo);
  const plain = join(root, "plain");
  mkdirSync(plain);
  expect((await move(plain, review.confirm)).warning).toContain("outside Git");
  await scene.add(plain);
  symlinkSync(plain, plain + "-link");
  await expect(move(plain + "-link", review.confirm)).rejects.toMatchObject({
    code: "already_added",
  });
  expect((await move(path, review.confirm)).warning).toBe("");
  expect(scene.db.prepare("SELECT trust FROM projects WHERE path = ?").get(path)?.trust).toBe(
    "ask",
  );
});

test("the same remote is enough even without a common commit", async () => {
  const path = join(root, "other");
  initRepository(env, path);
  for (const folder of [repo, path])
    git(env, folder, "remote", "add", "origin", "https://example.org/a/b.git");
  const scene = await open();
  renameSync(repo, repo + "-old");
  expect((await scene.call("projects.relocate", { project: scene.project, path })).warning).toBe(
    "",
  );
  expect(scene.db.prepare("SELECT trust FROM projects").get()?.trust).toBe("trusted");
});

test("a plain folder keeps its settings and automation at the new path", async () => {
  const scene = await open();
  const old = join(root, "old");
  const path = join(root, "renamed");
  mkdirSync(old);
  const project = await scene.add(old);
  const gone = () => scene.call("projects.missing", { project });
  expect(await gone()).toEqual({ missing: false });
  await scene.call("projects.rename", { id: project, name: "Notes" });
  const { schedule } = await scene.call("schedules.create", {
    name: "Read notes",
    enabled: true,
    trigger: { kind: "time", time: { kind: "every", minutes: 20 } },
    prompt: "Read the notes",
    target: { kind: "new", project, agent: "test" },
  });
  renameSync(old, path);
  expect(await gone()).toEqual({ missing: true });
  expect(await scene.call("projects.relocate", { project, path })).toEqual({
    warning: "",
    confirm: "",
    missing: [],
  });
  expect(await gone()).toEqual({ missing: false });
  expect(
    scene.db.prepare("SELECT path,name,trust FROM projects WHERE id=?").get(project),
  ).toMatchObject({ path, name: "Notes", trust: "trusted" });
  await scene.call("schedules.runNow", { id: schedule.id });
  await vi.waitFor(() => expect(scene.agent.last().options.folder).toBe(path));
});

test("without a saved identity the choice needs confirmation, even across a restart", async () => {
  const scene = await open();
  const path = join(root, "new");
  renameSync(repo, path);
  scene.db.prepare("DELETE FROM settings WHERE name=?").run("projectIdentity/" + scene.project);
  const reopened = await open({ db: scene.db });
  const params = { project: scene.project, path };
  const review = await reopened.call("projects.relocate", params);
  expect(review.warning).toContain("could not check");
  expect(
    (await reopened.call("projects.relocate", { ...params, confirm: review.confirm })).warning,
  ).toBe("");
});

test("history is remembered after restart and a different checkout with a shared first commit fits", async () => {
  const scene = await open();
  const path = join(root, "copy");
  git(env, root, "clone", repo, path);
  git(env, path, "remote", "remove", "origin");
  renameSync(repo, repo + "-gone");
  const reopened = await open({ db: scene.db });
  const project = scene.project;
  expect((await reopened.call("projects.relocate", { project, path })).warning).toBe("");
  expect((await reopened.call("projects.missing", { project })).missing).toBe(false);
  expect(await reopened.call("projects.remove", { id: project })).toBeDefined();
  expect(
    scene.db.prepare("SELECT value FROM settings WHERE name=?").get("projectIdentity/" + project),
  ).toBeUndefined();
});

test("a worktree without its Whaleshark mark is named and its link is left alone", async () => {
  const scene = await open();
  const session = await scene.start();
  const { folder } = await scene.details(session);
  const marked = await scene.start();
  const link = join(folder, ".git");
  const original = readFileSync(link, "utf8");
  const record = basename(original.trim());
  writeFileSync(join(repo, ".git", "worktrees", record, "whaleshark"), "another");
  const path = join(root, "renamed");
  renameSync(repo, path);
  expect((await scene.call("projects.relocate", { project: scene.project, path })).missing).toEqual(
    [{ folder }],
  );
  expect(head((await scene.details(marked)).folder)).toBe(head(path));
  expect(readFileSync(link, "utf8")).toBe(original);
});

test("the same remote path on another port needs confirmation", async () => {
  const path = join(root, "other");
  initRepository(env, path);
  git(env, repo, "remote", "add", "origin", "https://example.org:8443/a/b.git");
  git(env, path, "remote", "add", "origin", "https://example.org:9443/a/b.git");
  const scene = await open();
  renameSync(repo, repo + "-old");
  expect(
    (await scene.call("projects.relocate", { project: scene.project, path })).warning,
  ).toContain("no first commit");
});

test("relative remotes with different parents do not match", async () => {
  const path = join(root, "other", "copy");
  for (const f of [join(repo, "..", "origin.git"), join(path, "..", "origin.git"), path])
    initRepository(env, f);
  for (const f of [repo, path]) git(env, f, "remote", "add", "origin", "../origin.git");
  const scene = await open();
  renameSync(repo, repo + "-old");
  expect(
    (await scene.call("projects.relocate", { project: scene.project, path })).warning,
  ).toContain("no first commit");
});

test("a shared remote still matches a partial clone", async () => {
  const path = join(root, "other");
  initRepository(env, path);
  for (const f of [repo, path])
    git(env, f, "remote", "add", "origin", "https://example.org/a/b.git");
  git(env, path, "config", "remote.origin.promisor", "true");
  git(env, path, "config", "remote.origin.partialclonefilter", "blob:none");
  expect(git(env, path, "remote", "-v")).toContain("(fetch) [blob:none]");
  const scene = await open();
  renameSync(repo, repo + "-old");
  expect((await scene.call("projects.relocate", { project: scene.project, path })).warning).toBe(
    "",
  );
});

test("a worktree marked missing on restart resumes after choosing the renamed repository", async () => {
  const scene = await open();
  const session = await scene.start();
  const path = join(root, "renamed");
  renameSync(repo, path);
  const reopened = await open({ db: scene.db });
  await vi.waitFor(async () =>
    expect((await reopened.data(session)).worktree?.state).toBe("missing"),
  );
  expect(
    (await reopened.call("projects.relocate", { project: scene.project, path })).missing,
  ).toEqual([]);
  expect((await reopened.data(session)).worktree?.state).toBe("ready");
  await reopened.turnDone(session);
});
