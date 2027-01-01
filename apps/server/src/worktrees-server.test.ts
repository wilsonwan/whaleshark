import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorCode } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { migrations } from "./migrations.ts";
import { git, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import {
  addProject,
  connect,
  directoryChanges,
  entityData,
  folder,
  refusal,
  root,
  start,
  stop,
  useSessionServers,
} from "./test-session-server.ts";
import { notARepositoryMessage } from "./worktrees.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers("all");

const serverEnvironment = { GIT_CONFIG_NOSYSTEM: "1" };

const defaults = {
  copyIgnored: [".env", ".env.*"],
  worktreeByDefault: false,
  worktreeByDefaultSource: "default",
  defaultBase: null,
};

const remoteMain = { kind: "remote", remote: "origin", branch: "main", fetch: true };

const worktreeRefusal = "This folder is a worktree Whaleshark made for a session";

function callUnchecked(client: ProtocolClient, method: string, params: object): Promise<unknown> {
  return (
    client.client as unknown as { call(method: string, params: object): Promise<unknown> }
  ).call(method, params);
}

const bases = (client: ProtocolClient, project: string) =>
  client.client.call("worktrees.bases", { project });

const change = (client: ProtocolClient, params: object) =>
  callUnchecked(client, "projects.setWorktreeSettings", params);

const settings = (client: ProtocolClient) => entityData(client, "settings", "machine");

const addAt = async (client: ProtocolClient, path: string) =>
  (await client.client.call("projects.add", { path })).project;

let server: ServerProcess;
let client: ProtocolClient;
let project: string;
let head: string;

beforeAll(async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  const commits = ["2020", "2021", "2022"].map((year, index) => {
    const date = `${year}-01-01T00:00:00Z`;
    const dated = { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    write(folder, `${index}.txt`, `${index}\n`);
    git(dated, folder, "add", "-A");
    git(dated, folder, "commit", "-q", "-m", `${index}`);
    return git(env, folder, "rev-parse", "HEAD").trim();
  });
  const [first = "", second = "", third = ""] = commits;
  git(env, folder, "branch", "old", first);
  git(env, folder, "branch", "mid", second);
  git(env, folder, "remote", "add", "origin", join(root, "origin.git"));
  git(env, folder, "update-ref", "refs/remotes/origin/main", third);
  git(env, folder, "update-ref", "refs/remotes/origin/feature", second);
  git(env, folder, "update-ref", "refs/remotes/origin/release/1", first);
  git(env, folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  head = git(env, folder, "rev-parse", "--short", third).trim();
  server = await start("sessions", serverEnvironment);
  client = await connect();
  project = await addProject(client);
});

describe("worktrees.bases", () => {
  test("lists the current branch, the local and remote branches newest first, the default base and the project's defaults", async () => {
    expect(await bases(client, project)).toEqual({
      current: { branch: "main", commit: head },
      local: [{ branch: "main" }, { branch: "mid" }, { branch: "old" }],
      remote: [
        { remote: "origin", branch: "main" },
        { remote: "origin", branch: "feature" },
        { remote: "origin", branch: "release/1" },
      ],
      default: remoteMain,
      truncated: false,
      omitted: 0,
      defaults,
    });
  });

  test("a folder outside a repository is not_a_repository, an unknown project not_found, and params of another shape invalid_params", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    expect(await refusal(bases(client, (await addAt(client, plain)).id))).toEqual({
      code: errorCode.notARepository,
      message: notARepositoryMessage,
    });
    expect(await refusal(bases(client, "no-such-project"))).toEqual({
      code: errorCode.notFound,
      message: "No folder has this id.",
    });
    for (const params of [{}, { project: 7 }, { project: "a".repeat(1000) }]) {
      expect(await refusal(callUnchecked(client, "worktrees.bases", params))).toMatchObject({
        code: errorCode.invalidParams,
      });
    }
  });
});

describe("projects.setWorktreeSettings", () => {
  test("a change replaces field by field, null restores the rule, and a stored base that is gone is passed over", async () => {
    expect(await change(client, { project, copyIgnored: [".env", "config/*.local.json"] })).toEqual(
      {},
    );
    expect(await change(client, { project, worktreeByDefault: true })).toEqual({});
    const base = { kind: "local", branch: "mid" };
    expect(await change(client, { project, defaultBase: base })).toEqual({});
    expect(await bases(client, project)).toMatchObject({
      defaults: {
        copyIgnored: [".env", "config/*.local.json"],
        worktreeByDefault: true,
        defaultBase: base,
      },
      default: base,
    });

    const gone = { kind: "local", branch: "deleted-branch" };
    await change(client, { project, defaultBase: gone });
    expect(await bases(client, project)).toMatchObject({
      defaults: { defaultBase: gone },
      default: remoteMain,
    });

    await change(client, { project, copyIgnored: [], worktreeByDefault: false, defaultBase: null });
    expect(await bases(client, project)).toMatchObject({
      defaults: { copyIgnored: [], worktreeByDefault: false, defaultBase: null },
      default: remoteMain,
    });
  });

  test("each project has its own settings, kept out of the directory, and a change sends no directory change", async () => {
    const other = join(root, "other");
    initRepository(testGitEnvironment(root), other);
    const two = (await addAt(client, other)).id;
    const before = await entityData(client, "project", two);
    const from = client.events.length;
    await change(client, { project: two, worktreeByDefault: true, copyIgnored: ["x"] });
    expect((await bases(client, two)).defaults).toMatchObject({ worktreeByDefault: true });
    expect((await bases(client, project)).defaults.worktreeByDefault).not.toBe(true);
    expect(await entityData(client, "project", two)).toEqual(before);
    expect(Object.keys(before)).not.toContain("copyIgnored");
    expect(directoryChanges(client, from)).toEqual([]);
  });

  test("an unknown project is not_found, and a bad field is invalid_params and changes nothing", async () => {
    expect(
      await refusal(change(client, { project: "no-such-project", worktreeByDefault: true })),
    ).toEqual({ code: errorCode.notFound, message: 'No folder has the id "no-such-project"' });
    await change(client, {
      project,
      copyIgnored: ["keep"],
      worktreeByDefault: true,
      defaultBase: { kind: "local", branch: "old" },
    });
    const before = (await bases(client, project)).defaults;
    for (const fields of [
      { copyIgnored: ["../secret"] },
      { worktreeByDefault: "yes" },
      { defaultBase: { kind: "tag", name: "v1" } },
      { worktreeByDefault: false, copyIgnored: ["../x"] },
      {},
      { copyIgnore: [".env"] },
    ]) {
      expect(await refusal(change(client, { project, ...fields }))).toMatchObject({
        code: errorCode.invalidParams,
      });
    }
    expect((await bases(client, project)).defaults).toEqual(before);
  });
});

describe("settings.update with the worktree settings", () => {
  test("one setting changed leaves the others, a folder need not exist and is not made, and null and an empty prefix are values", async () => {
    const missing = join(root, "not", "made", "yet");
    await client.client.call("settings.update", { worktreeFolder: missing, branchPrefix: "ada/" });
    await client.client.call("settings.update", { defaultProjectTrust: "trusted" });
    expect(await settings(client)).toMatchObject({
      worktreeFolder: missing,
      branchPrefix: "ada/",
      defaultProjectTrust: "trusted",
    });
    expect(existsSync(join(root, "not"))).toBe(false);
    await client.client.call("settings.update", {
      worktreeFolder: null,
      branchPrefix: "",
      defaultProjectTrust: "ask",
    });
    expect(await settings(client)).toMatchObject({ worktreeFolder: null, branchPrefix: "" });
  });

  test("a bad folder or prefix is invalid_params, even beside a good one, and changes nothing", async () => {
    const before = await settings(client);
    const from = client.events.length;
    const logged = server.stderr().length;
    for (const params of [
      { worktreeFolder: "worktrees" },
      { worktreeFolder: "/tmp/a\nb" },
      { branchPrefix: "-x/" },
      { worktreeFolder: "/tmp/ok", branchPrefix: "-x" },
      { defaultProjectTrust: "trusted", branchPrefix: "a b" },
    ]) {
      expect(await refusal(callUnchecked(client, "settings.update", params))).toMatchObject({
        code: errorCode.invalidParams,
      });
    }
    expect(await settings(client)).toEqual(before);
    expect(directoryChanges(client, from)).toEqual([]);
    expect(server.stderr().slice(logged)).not.toContain("Set the setting");
  });
});

describe("projects.add and the worktree folder", () => {
  const useWorktreeFolder = (path: string | null) =>
    client.client.call("settings.update", { worktreeFolder: path });

  test("a folder inside the worktree folder, itself, or one reached through a link is not_allowed, and a sibling with the same start is added", async () => {
    const real = join(root, "worktrees-real");
    const inside = join(real, "repo", "branch");
    mkdirSync(inside, { recursive: true });
    const linkToFolder = join(root, "worktrees-link");
    symlinkSync(real, linkToFolder);
    const outsideLink = join(root, "link-into-worktrees");
    symlinkSync(inside, outsideLink);
    const sibling = join(root, "worktrees-real-other");
    mkdirSync(sibling);
    await useWorktreeFolder(linkToFolder);
    for (const path of [inside, real, join(linkToFolder, "repo", "branch"), outsideLink]) {
      expect(await refusal(client.client.call("projects.add", { path }))).toEqual({
        code: errorCode.notAllowed,
        message: worktreeRefusal,
      });
    }
    expect((await addAt(client, sibling)).path).toBe(sibling);
    await useWorktreeFolder(null);
  });

  test("changing the folder moves the refusal, null puts it back at the default, and a project added before stays", async () => {
    const first = join(root, "first");
    const second = join(root, "second");
    mkdirSync(join(first, "x"), { recursive: true });
    mkdirSync(join(second, "y"), { recursive: true });
    await useWorktreeFolder(first);
    expect(await refusal(client.client.call("projects.add", { path: join(first, "x") }))).toEqual({
      code: errorCode.notAllowed,
      message: worktreeRefusal,
    });
    await useWorktreeFolder(second);
    expect((await addAt(client, join(first, "x"))).path).toBe(join(first, "x"));
    expect(await refusal(client.client.call("projects.add", { path: join(second, "y") }))).toEqual({
      code: errorCode.notAllowed,
      message: worktreeRefusal,
    });
    await useWorktreeFolder(root);
    const { entities } = await client.client.call("directory.subscribe", {});
    expect(entities.some((entity) => entity.kind === "project" && entity.id === project)).toBe(
      true,
    );
    await useWorktreeFolder(null);
    expect((await addAt(client, join(second, "y"))).path).toBe(join(second, "y"));
  });
});

test("a folder and a prefix reach every subscriber, are not written to the log, and they and a project's settings are kept by a restart", async () => {
  const chosen = join(root, "chosen-worktrees");
  const other = await connect();
  const watched = [client, other].map((watcher) => ({ watcher, from: watcher.events.length }));
  const logged = server.stderr().length;
  await change(client, {
    project,
    worktreeByDefault: true,
    defaultBase: { kind: "local", branch: "mid" },
  });
  expect(
    await client.client.call("settings.update", { worktreeFolder: chosen, branchPrefix: "ada/" }),
  ).toEqual({});
  const expected = { ...(await settings(client)), worktreeFolder: chosen, branchPrefix: "ada/" };
  for (const { watcher, from } of watched) {
    await vi.waitFor(() => expect(directoryChanges(watcher, from)).toEqual(["settings"]), {
      timeout: 10_000,
    });
    const [changed] = watcher.events
      .slice(from)
      .flatMap((event) => (event.name === "directory.changed" ? event.data.entities : []));
    expect(changed).toEqual(expect.objectContaining({ kind: "settings", data: expected }));
  }
  const log = server.stderr().slice(logged);
  expect(log).toMatch(/^Set the setting worktreeFolder$/m);
  expect(log).toMatch(/^Set the setting branchPrefix$/m);
  expect(log).not.toContain(chosen);
  expect(log).not.toContain("ada/");
  expect(existsSync(chosen)).toBe(false);
  const kept = (await bases(client, project)).defaults;
  await stop(server);

  server = await start("sessions", serverEnvironment);
  client = await connect();
  expect(await settings(client)).toEqual(expected);
  expect((await bases(client, project)).defaults).toEqual(kept);
});

test("migration 9 gives every existing project the default worktree settings and keeps its data", () => {
  const db = new DatabaseSync(":memory:");
  for (const migration of migrations.slice(0, 8)) migration.run(db);
  db.prepare(
    "INSERT INTO projects (id, name, path, trust) VALUES ('p1', 'api', '/srv/api', 'trusted')",
  ).run();
  migrations[8]?.run(db);
  expect(
    db
      .prepare(
        "SELECT id, name, path, trust, copy_ignored, worktree_by_default, default_base FROM projects",
      )
      .all(),
  ).toEqual([
    {
      id: "p1",
      name: "api",
      path: "/srv/api",
      trust: "trusted",
      copy_ignored: '[".env",".env.*"]',
      worktree_by_default: 0,
      default_base: null,
    },
  ]);
});
