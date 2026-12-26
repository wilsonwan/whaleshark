import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Params } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { testGitEnvironment, writeGitWrapper } from "./git-test-support.ts";
import {
  connect,
  dataDir,
  entityData,
  stop,
  folder,
  home,
  refusal,
  root,
  start,
  useSessionServers,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";
import { firstTools } from "./tools/first-tools.ts";

vi.setConfig({ testTimeout: 60000 });
useSessionServers();

const create = async (client: ProtocolClient, params: Params<"projects.create">) =>
  (await client.client.call("projects.create", params)).project;
const refused = async (client: ProtocolClient, params: Params<"projects.create">) =>
  refusal(client.client.call("projects.create", params));

async function connected(setup = "sessions", env = testGitEnvironment(root)) {
  await start(setup, env as Record<string, string>);
  return connect();
}

test("a name alone makes the folder in ~/projects, with a Git repository a session can work in", async () => {
  const client = await connected();
  const project = await create(client, { name: "My first app" });
  const path = join(home, "projects", "My first app");
  expect(project).toMatchObject({ name: "My first app", path, trust: "trusted" });
  expect(readdirSync(path)).toEqual([".git"]);
  const bases = await client.client.call("worktrees.bases", { project: project.id });
  expect(bases.current.commit).toBeNull();
  const status = await client.client.call("git.status", { target: { project: project.id } });
  expect(status.repository).toMatchObject({ head: null });

  expect((await create(client, { name: "Zweites Spiel 🐋" })).path).toBe(
    join(home, "projects", "Zweites Spiel 🐋"),
  );
  expect((await create(client, { name: "elsewhere", parent: folder })).path).toBe(
    join(folder, "elsewhere"),
  );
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
  const { id, path } = await create(client, { name: "plain" });
  expect(readdirSync(path)).toEqual([]);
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

test("two requests for one name make one project, and a full server makes no folder", async () => {
  const client = await connected("few-projects");
  const replies = await Promise.allSettled([
    create(client, { name: "same" }),
    create(client, { name: "same" }),
  ]);
  expect(replies.map((reply) => reply.status).sort()).toEqual(["fulfilled", "rejected"]);
  await create(client, { name: "second" });
  await create(client, { name: "third" });
  expect((await refused(client, { name: "fourth" })).code).toBe("too_many_projects");
  expect(readdirSync(join(home, "projects")).sort()).toEqual(["same", "second", "third"]);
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
  expect((await create(client, { session: second.id, name: "New" })).path).toBe(
    join(home, "projects", "New"),
  );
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
    await client.client.call("sessions.delete", { session: session.id });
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
