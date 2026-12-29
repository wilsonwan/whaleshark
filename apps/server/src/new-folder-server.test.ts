import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { encodeMessage, sessionFolderRecoveryFeature, type Params } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { commitAll, git, testGitEnvironment, writeGitWrapper } from "./git-test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  socketPath,
  stop,
  folder,
  home,
  refusal,
  root,
  start,
  startSession,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import { RawClient, type ProtocolClient } from "./test-support.ts";
import { firstTools } from "./tools/first-tools.ts";

vi.setConfig({ testTimeout: 60000 });
useSessionServers();

const create = async (client: ProtocolClient, params: Params<"projects.create">) =>
  (await client.client.call("projects.create", params)).project;
const freeName = async (client: ProtocolClient, params: Params<"projects.freeName">) =>
  (await client.client.call("projects.freeName", params)).name;
const usualPlace = (name: string) => join(home, "projects", name);
const readmeOf = (path: string) => readFileSync(join(path, "README.md"), "utf8");
const refused = async (client: ProtocolClient, params: Params<"projects.create">) =>
  refusal(client.client.call("projects.create", params));

async function connected(setup = "sessions", env = testGitEnvironment(root)) {
  await start(setup, env as Record<string, string>);
  return connect();
}

test("a name alone makes the folder in ~/projects, with a README and one commit that a worktree can start from", async () => {
  const env = testGitEnvironment(root);
  const client = await connected("sessions", env);
  const project = await create(client, { name: "My first app" });
  const path = join(home, "projects", "My first app");
  expect(project).toMatchObject({ name: "My first app", path, trust: "trusted" });
  expect(readdirSync(path).sort()).toEqual([".git", "README.md"]);
  expect(readmeOf(path)).toBe("# My first app\n");
  expect(git(env, path, "log", "--format=%an <%ae>|%s")).toBe(
    "Ada Test <ada@example.com>|First commit\n",
  );
  expect(git(env, path, "status", "--porcelain")).toBe("");
  const bases = await client.client.call("worktrees.bases", { project: project.id });
  expect(bases.current.commit).toBeTruthy();
  const { session } = await client.client.call("sessions.start", {
    project: project.id,
    agent: "fake",
    worktree: { base: { kind: "current" }, branch: "notes" },
  });
  const { worktree } = await entityData(client, "session", session.id);
  expect(worktree).toEqual({ branch: "notes", state: "ready" });

  expect((await create(client, { name: "Zweites Spiel 🐋" })).path).toBe(
    join(home, "projects", "Zweites Spiel 🐋"),
  );
  expect((await create(client, { name: "elsewhere", parent: folder })).path).toBe(
    join(folder, "elsewhere"),
  );
});

test.each([
  ["Paper Boats & Co!", "# Paper Boats & Co!\n"],
  ["纸船计划", "# 纸船计划\n"],
  ["my_app", "# my_app\n"],
  ["_boats_ *new* [draft]", "# \\_boats\\_ \\*new\\* \\[draft]\n"],
])("a folder named %s has exactly that name, and its README reads as it", async (name, readme) => {
  const client = await connected();
  const { path } = await create(client, { name });
  expect(path).toBe(usualPlace(name));
  expect(readmeOf(path)).toBe(readme);
});

test("without a name and address for Git the folder is added with a README that nobody committed", async () => {
  const env = testGitEnvironment(root);
  mkdirSync(join(home, "work"));
  writeFileSync(join(home, "work.inc"), "[user]\n\tname = Ada\n\temail = ada@work.example\n");
  const configure = (text: string) => writeFileSync(join(home, ".gitconfig"), text);
  configure(`[includeIf "gitdir:${home}/work/"]\n\tpath = ${home}/work.inc\n`);
  const client = await connected("sessions", env);
  const make = (params: Params<"projects.create">) => client.client.call("projects.create", params);

  const { project, noCommit } = await make({ name: "site" });
  expect(noCommit).toEqual({ reason: "identity" });
  expect(project).toMatchObject({ path: usualPlace("site"), trust: "trusted" });
  expect(git(env, project.path, "status", "--porcelain")).toBe("?? README.md\n");
  expect(git(env, project.path, "rev-list", "--all")).toBe("");

  const there = await make({ name: "site", parent: join(home, "work") });
  expect(there.noCommit).toBeUndefined();
  expect(git(env, there.project.path, "log", "--format=%ae")).toBe("ada@work.example\n");

  configure("[user]\n\tname = Ada\n");
  expect((await make({ name: "half" })).noCommit).toEqual({ reason: "identity" });
});

test("the person's hooks and ignore file count: a refusal is told, and an ignored README is committed", async () => {
  const hooks = join(root, "hooks");
  mkdirSync(hooks);
  const env = testGitEnvironment(
    root,
    `[core]\n\thooksPath = ${hooks}\n\texcludesFile = ${join(root, "ignored")}\n`,
  );
  writeFileSync(join(root, "ignored"), "README.md\n");
  const client = await connected("sessions", env);
  expect((await client.client.call("projects.create", { name: "ignored" })).noCommit).toBe(
    undefined,
  );
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho 'error: not today' >&2\nexit 1\n");
  chmodSync(join(hooks, "pre-commit"), 0o755);
  const { project, noCommit } = await client.client.call("projects.create", { name: "refused" });
  expect(noCommit).toEqual({ reason: "failed", message: "error: not today" });
  rmSync(join(hooks, "pre-commit"));
  commitAll(env, project.path);
  expect(git(env, project.path, "status", "--porcelain")).toBe("");
});

test("only the folder that the request makes is trusted, and its trust can be changed", async () => {
  const client = await connected();
  const made = await create(client, { name: "made" });
  expect(made.trust).toBe("trusted");
  await client.client.call("projects.setTrust", { project: made.id, trust: "untrusted" });
  await client.waitForEvent(
    (event) =>
      event.name === "directory.changed" && JSON.stringify(event.data).includes('"untrusted"'),
  );

  const before = join(folder, "before");
  mkdirSync(before);
  expect((await refused(client, { name: "before", parent: folder })).code).toBe("already_exists");
  const { project: added } = await client.client.call("projects.add", { path: before });
  expect(added.trust).toBe("ask");
  expect((await create(client, { name: "inside", parent: before })).trust).toBe("ask");
  await client.client.call("projects.setTrust", { project: added.id, trust: "trusted" });
  expect((await create(client, { name: "inside too", parent: before })).trust).toBe("trusted");
});

test("no tool of an agent adds a project or makes one", () => {
  const names = firstTools().map(({ name }) => name);
  expect(names.filter((name) => name.includes("project"))).toEqual(["project_list"]);
});

test("without a Git that works the project is a plain folder", async () => {
  const env = testGitEnvironment(root);
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeGitWrapper(bin, env, 'case " $* " in *" init "*) mkdir .git; exit 1;; esac');
  const client = await connected("sessions", { ...env, PATH: `${bin}:${env.PATH}` });
  const { project, noCommit } = await client.client.call("projects.create", { name: "plain" });
  const { id, path } = project;
  expect(noCommit).toEqual({ reason: "no-git" });
  expect(readdirSync(path)).toEqual(["README.md"]);
  expect((await client.client.call("folders.list", { path })).project).toBeDefined();
  writeFileSync(join(path, "notes"), "keep");
  expect((await refusal(client.client.call("git.init", { target: { project: id } }))).code).toBe(
    "git_failed",
  );
  expect(existsSync(join(path, "notes"))).toBe(true);
});

test("a name in use, a name that is no folder name and a place that takes no folder are refused, with nothing made", async () => {
  const client = await connected();
  for (const name of ["", ".", "..", "-x", "a/b", "a\n", "é".repeat(128)])
    expect((await refused(client, { name })).code, name).toBe("invalid_params");
  expect(existsSync(join(home, "projects"))).toBe(false);

  mkdirSync(join(folder, "taken"));
  writeFileSync(join(folder, "file"), "kept");
  symlinkSync("missing", join(folder, "broken"));
  for (const name of ["taken", "file", "broken"])
    expect(await refused(client, { name, parent: folder })).toEqual({
      code: "already_exists",
      message: `A file or folder named ${name} is already in that folder.`,
    });

  const locked = join(root, "locked");
  mkdirSync(locked, { mode: 0o500 });
  const staging = join(root, ".whaleshark-clone-246811cc-340b-44c3-a90a-0281ec370647");
  mkdirSync(staging);
  for (const [parent, code] of [
    [join(root, "absent"), "not_found"],
    [join(folder, "file"), "not_a_folder"],
    [locked, "permission_denied"],
    [dataDir, "not_allowed"],
    [staging, "not_allowed"],
  ] as const)
    expect((await refused(client, { name: "new", parent })).code, parent).toBe(code);

  await client.client.call("settings.update", { worktreeFolder: join(root, "worktrees") });
  expect((await refused(client, { name: "worktrees", parent: root })).code).toBe("not_allowed");
  expect(existsSync(join(root, "worktrees"))).toBe(false);

  writeFileSync(join(home, "projects"), "a file");
  expect((await refused(client, { name: "new" })).code).toBe("not_a_folder");
  rmSync(join(home, "projects"));
  expect(readdirSync(folder).sort()).toEqual(["broken", "file", "taken"]);
  expect(statSync(join(folder, "taken")).isDirectory()).toBe(true);
});

test("a free name is the typed one or the next with a number, and asking for it makes nothing", async () => {
  const client = await connected();
  expect(await freeName(client, { name: "site" })).toBe("site");
  expect(existsSync(join(home, "projects"))).toBe(false);

  mkdirSync(join(folder, "taken"));
  mkdirSync(join(folder, "taken-2"));
  writeFileSync(join(folder, "file"), "");
  symlinkSync("missing", join(folder, "broken"));
  const long = "é".repeat(127) + "x";
  mkdirSync(join(folder, long));
  const before = readdirSync(folder);
  for (const [name, free] of [
    ["new", "new"],
    ["taken", "taken-3"],
    ["file", "file-2"],
    ["broken", "broken-2"],
    [long, `${"é".repeat(126)}-2`],
  ] as const)
    expect(await freeName(client, { name, parent: folder }), name).toBe(free);
  expect(readdirSync(folder)).toEqual(before);

  const refusedName = async (params: Params<"projects.freeName">) =>
    (await refusal(client.client.call("projects.freeName", params))).code;
  expect(await refusedName({ name: "site", parent: join(root, "absent") })).toBe("not_found");
  expect(await refusedName({ name: "site", parent: join(folder, "file") })).toBe("not_a_folder");
  expect(await refusedName({ name: "a/b" })).toBe("invalid_params");
  mkdirSync(join(folder, "full"));
  for (let number = 2; number <= 99; number++) mkdirSync(join(folder, `full-${number}`));
  expect(await refusedName({ name: "full", parent: folder })).toBe("already_exists");
});

test("a name that a folder of the list has is refused as taken, also when that folder is gone", async () => {
  const client = await connected();
  const linked = join(root, "linked");
  symlinkSync(folder, linked);
  for (const parent of [undefined, folder, linked]) {
    const params = { name: parent === linked ? "linked site" : "site", ...(parent && { parent }) };
    const { path } = await create(client, params);
    expect((await refused(client, params)).code, parent).toBe("already_exists");
    expect(readmeOf(path), parent).toBe(`# ${params.name}\n`);
    rmSync(path, { recursive: true });
    expect((await refused(client, params)).code, parent).toBe("already_exists");
    expect(existsSync(path), parent).toBe(false);
    expect(await freeName(client, params), parent).toBe(`${params.name}-2`);
  }
});

test("two requests for one name make one project, and a full server makes no folder", async () => {
  const client = await connected("few-projects");
  const replies = await Promise.allSettled([
    create(client, { name: "same" }),
    create(client, { name: "same" }),
  ]);
  expect(replies.map((reply) => reply.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(replies.find((reply) => reply.status === "rejected")?.reason).toMatchObject({
    failure: { code: "already_exists" },
  });
  await create(client, { name: "second" });
  await create(client, { name: "third" });
  for (const name of ["fourth", "same"])
    expect((await refused(client, { name })).code, name).toBe("too_many_projects");
  expect(readdirSync(join(home, "projects")).sort()).toEqual(["same", "second", "third"]);
});

test("a second client sees one session continue without its missing folder and the same binding survives restart", async () => {
  const server = await start();
  const before = await connect();
  const project = await addProject(before);
  const session = await startSession(before, "fake", project);
  const other = await startSession(before, "fake", project);
  const watching = await connect(undefined, sessionFolderRecoveryFeature);
  expect(await turn(before, session, "first")).toBe("done");
  renameSync(folder, folder + "-gone");
  expect(await turn(before, session, "next")).toBe("error");
  const failed = await timeline(before, session);
  const { project: id } = await before.client.call("sessions.continueWithoutFolder", {
    session,
    project,
  });
  for (const peer of [before, watching]) {
    await peer.waitForEvent(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(
          (row) => row.kind === "session" && row.id === session && row.data.project === id,
        ),
    );
    expect(await entityData(peer, "project", id)).toMatchObject({
      withoutFolder: true,
      trust: "ask",
    });
    expect((await entityData(peer, "session", other)).project).toBe(project);
  }
  watching.close();
  before.close();
  await stop(server);
  await start();
  const after = await connect();
  expect(await timeline(after, session)).toEqual(failed);
  expect((await entityData(after, "session", session)).project).toBe(id);
  if ((await after.client.call("projects.toTrust", { project: id })).holds)
    await after.client.call("projects.setTrust", { project: id, trust: "trusted" });
  expect(await turn(after, session, "next")).toBe("done");
  expect(await turn(after, other, "still missing")).toBe("error");
});

test("each session without a folder has its own empty place and can move into an empty folder", async () => {
  const client = await connected();
  const begin = async () =>
    (await client.client.call("sessions.start", { project: "no-folder", agent: "fake" })).session;
  const first = await begin();
  const second = await begin();
  const path = join(dataDir, "without-folder", first.data.project);
  const other = join(dataDir, "without-folder", second.data.project);
  expect(other).not.toBe(path);
  expect(readdirSync(path)).toEqual([]);
  expect(readdirSync(other)).toEqual([]);
  writeFileSync(join(path, ".notes"), "keep");
  const params = { session: first.id, name: "Ideas", parent: folder };
  const destination = join(folder, "Ideas");
  mkdirSync(destination);
  writeFileSync(join(destination, "taken"), "here");
  expect((await refused(client, params)).code).toBe("already_exists");
  expect(readdirSync(destination)).toEqual(["taken"]);
  expect(readdirSync(path)).toEqual([".notes"]);
  rmSync(join(destination, "taken"));
  const moved = await create(client, params);
  expect(moved).toMatchObject({ id: first.data.project, name: "Ideas", path: destination });
  expect(moved.withoutFolder).toBeUndefined();
  expect(existsSync(path)).toBe(false);
  expect(readdirSync(destination)).toEqual([".notes"]);
  expect((await refused(client, params)).code).toBe("invalid_params");
  const promoted = await client.client.call("projects.create", { session: second.id, name: "New" });
  expect(promoted.project.path).toBe(usualPlace("New"));
  expect(promoted.noCommit).toBeUndefined();
  expect(readdirSync(usualPlace("New"))).toEqual([]);
});

test("deleting a session without a folder removes its empty place and keeps one with files", async () => {
  const client = await connected();
  const remove = async (file?: string) => {
    const { session } = await client.client.call("sessions.start", {
      project: "no-folder",
      agent: "fake",
    });
    const { project } = session.data;
    const path = join(dataDir, "without-folder", project);
    if (file) writeFileSync(join(path, file), "keep");
    await client.client.call("sessions.archive", { session: session.id, archived: true });
    const deleted = await client.client.call("sessions.delete", { session: session.id });
    expect(deleted).toEqual(file ? { keptPath: path } : {});
    return { project, path };
  };
  const empty = await remove();
  expect(existsSync(empty.path)).toBe(false);
  expect(await client.client.call("projects.remove", { id: empty.project })).toMatchObject({
    kept: { count: 0 },
  });
  const full = await remove("notes");
  expect(readdirSync(full.path)).toEqual(["notes"]);
  expect((await entityData(client, "project", full.project)).withoutFolder).toBe(true);
});

test("an older client keeps files and gets the original empty reply", async () => {
  const client = await connected();
  const { session } = await client.client.call("sessions.start", {
    project: "no-folder",
    agent: "fake",
  });
  const path = join(dataDir, "without-folder", session.data.project);
  writeFileSync(join(path, "notes"), "kept");
  await client.client.call("sessions.archive", { session: session.id, archived: true });
  const old = await RawClient.connect(socketPath);
  try {
    old.hello();
    old.write(
      encodeMessage({
        type: "request",
        id: 1,
        method: "sessions.delete",
        params: { session: session.id },
      }),
    );
    expect(await old.reply(1)).toEqual({ type: "reply", id: 1, result: {} });
    expect(readdirSync(path)).toEqual(["notes"]);
  } finally {
    old.destroy();
  }
});

test("only the private folder is counted and removed, including hidden files but not link targets", async () => {
  const client = await connected();
  const { session } = await client.client.call("sessions.start", {
    project: "no-folder",
    agent: "fake",
  });
  const params = { session: session.id };
  const path = join(dataDir, "without-folder", session.data.project);
  mkdirSync(join(path, "nested"));
  writeFileSync(join(path, "nested", ".notes"), "hello");
  writeFileSync(join(path, "second"), "123");
  writeFileSync(join(folder, "outside"), "untouched");
  symlinkSync(folder, join(path, "link"));
  symlinkSync(join(folder, "outside"), join(path, "file"));
  await refusal(client.client.call("sessions.delete", { ...params, deleteFiles: true }));
  expect(existsSync(path)).toBe(true);
  await client.client.call("sessions.archive", { ...params, archived: true });
  expect(await client.client.call("sessions.privateFiles", params)).toEqual({
    folder: { path, bytes: 8, shared: false },
  });
  expect(await client.client.call("sessions.delete", { ...params, deleteFiles: true })).toEqual({});
  expect(existsSync(path)).toBe(false);
  expect(existsSync(join(folder, "outside"))).toBe(true);
});

test.each(["root", "folder"])("leaves a linked private %s alone", async (location) => {
  const client = await connected();
  const { session } = await client.client.call("sessions.start", {
    project: "no-folder",
    agent: "fake",
  });
  const params = { session: session.id };
  const parent = join(dataDir, "without-folder");
  const path = join(parent, session.data.project);
  const outside = location === "root" ? join(folder, session.data.project) : folder;
  if (location === "root") mkdirSync(outside);
  writeFileSync(join(outside, "notes"), "outside");
  const replaced = location === "root" ? parent : path;
  rmSync(replaced, { recursive: true });
  symlinkSync(folder, replaced);
  await client.client.call("sessions.archive", { ...params, archived: true });
  expect(await client.client.call("sessions.privateFiles", params)).toEqual({
    folder: { path, shared: false },
  });
  expect(await client.client.call("sessions.delete", { ...params, deleteFiles: true })).toEqual({
    keptPath: path,
  });
  expect(existsSync(join(outside, "notes"))).toBe(true);
});

test("a shared private folder and a promoted project are not eligible for deletion", async () => {
  const client = await connected();
  const { session } = await client.client.call("sessions.start", {
    project: "no-folder",
    agent: "fake",
  });
  const params = { session: session.id };
  const { session: second } = await client.client.call("sessions.start", {
    project: session.data.project,
    agent: "fake",
  });
  await client.client.call("sessions.archive", { ...params, archived: true });
  expect(await client.client.call("sessions.privateFiles", params)).toMatchObject({
    folder: { shared: true },
  });
  await refusal(client.client.call("sessions.delete", { ...params, deleteFiles: true }));
  await client.client.call("sessions.delete", params);
  await create(client, { session: second.id, name: "Saved" });
  const other = { session: second.id };
  await client.client.call("sessions.archive", { ...other, archived: true });
  expect(await client.client.call("sessions.privateFiles", other)).toEqual({});
  await refusal(client.client.call("sessions.delete", { ...other, deleteFiles: true }));
  await client.client.call("sessions.delete", other);
  expect(existsSync(join(home, "projects", "Saved"))).toBe(true);
});

test("after a restart the private folder still belongs to its session and can be made permanent", async () => {
  const server = await start();
  const before = await connect();
  const create = { project: "no-folder", agent: "fake" };
  for (const extra of [
    { worktree: { base: { kind: "current" as const } } },
    { from: { kind: "issue" as const, number: 1 } },
  ]) {
    expect(
      (await refusal(before.client.call("sessions.start", { ...create, ...extra }))).code,
    ).toBe("invalid_params");
  }
  expect(existsSync(join(dataDir, "without-folder"))).toBe(false);
  const { session } = await before.client.call("sessions.start", create);
  const id = session.data.project;
  const path = join(dataDir, "without-folder", id);
  expect(await entityData(before, "project", id)).toMatchObject({
    withoutFolder: true,
    name: "Without a folder",
    path,
  });
  await before.client.call("sessions.archive", { session: session.id, archived: true });
  before.close();
  await stop(server);
  rmSync(path, { recursive: true });
  await start();
  const after = await connect();
  expect((await entityData(after, "project", id)).withoutFolder).toBe(true);
  await after.client.call("sessions.archive", { session: session.id, archived: false });
  expect(readdirSync(path)).toEqual([]);
  await after.client.call("projects.create", { session: session.id, name: "Saved" });
  expect(await entityData(after, "project", id)).toMatchObject({
    name: "Saved",
    path: join(home, "projects", "Saved"),
  });
  expect((await entityData(after, "session", session.id)).project).toBe(id);
});
