import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import { missingGitMessage } from "./git-run.ts";
import {
  commitAll,
  git,
  initRepository,
  testGitEnvironment,
  write,
  type GitEnvironment,
} from "./git-test-support.ts";
import {
  addProject,
  connect,
  dataDir,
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
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

const serverEnvironment = { GIT_CONFIG_NOSYSTEM: "1" };

const defaults = {
  copyIgnored: [".env", ".env.*"],
  worktreeByDefault: false,
  defaultBase: null,
};

const worktreeRefusal = "This folder is a worktree Whaleshark made for a session";

function callUnchecked(client: ProtocolClient, method: string, params: object): Promise<unknown> {
  return (
    client.client as unknown as { call(method: string, params: object): Promise<unknown> }
  ).call(method, params);
}

const bases = (client: ProtocolClient, project: string) =>
  client.client.call("worktrees.bases", { project });

const settings = (client: ProtocolClient) => entityData(client, "settings", "machine");

function commitOn(env: GitEnvironment, dir: string, date: string, file: string): string {
  write(dir, file, `${file}\n`);
  const dated = { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  git(dated, dir, "add", "-A");
  git(dated, dir, "commit", "-q", "-m", file);
  return git(env, dir, "rev-parse", "HEAD").trim();
}

function repositoryWithBranches(): { env: GitEnvironment; head: string } {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  const first = commitOn(env, folder, "2020-01-01T00:00:00Z", "one.txt");
  const second = commitOn(env, folder, "2021-01-01T00:00:00Z", "two.txt");
  const head = commitOn(env, folder, "2022-01-01T00:00:00Z", "three.txt");
  git(env, folder, "branch", "old", first);
  git(env, folder, "branch", "mid", second);
  git(env, folder, "remote", "add", "origin", join(root, "origin.git"));
  git(env, folder, "update-ref", "refs/remotes/origin/main", head);
  git(env, folder, "update-ref", "refs/remotes/origin/feature", second);
  git(env, folder, "update-ref", "refs/remotes/origin/release/1", first);
  git(env, folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  return { env, head };
}

describe("worktrees.bases", () => {
  test("lists the current branch, the local and remote branches newest first, the default base and the project's defaults", async () => {
    const { env, head } = repositoryWithBranches();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect(await bases(client, project)).toEqual({
      current: { branch: "main", commit: git(env, folder, "rev-parse", "--short", head).trim() },
      local: [{ branch: "main" }, { branch: "mid" }, { branch: "old" }],
      remote: [
        { remote: "origin", branch: "main" },
        { remote: "origin", branch: "feature" },
        { remote: "origin", branch: "release/1" },
      ],
      default: { kind: "remote", remote: "origin", branch: "main", fetch: true },
      truncated: false,
      omitted: 0,
      defaults,
    });
  });

  test("a detached head has no branch, and a repository with no remote starts from the current commit", async () => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    const head = commitOn(env, folder, "2022-01-01T00:00:00Z", "one.txt");
    git(env, folder, "checkout", "-q", "--detach");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect(await bases(client, project)).toEqual({
      current: { branch: null, commit: git(env, folder, "rev-parse", "--short", head).trim() },
      local: [{ branch: "main" }],
      remote: [],
      default: { kind: "current" },
      truncated: false,
      omitted: 0,
      defaults,
    });
  });

  test("reading the bases changes nothing in the repository", async () => {
    const { env } = repositoryWithBranches();
    const refs = () => git(env, folder, "for-each-ref");
    const before = refs();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    await bases(client, project);
    expect(refs()).toBe(before);
    expect(git(env, folder, "worktree", "list", "--porcelain")).toBe(
      `worktree ${folder}\nHEAD ${git(env, folder, "rev-parse", "HEAD").trim()}\nbranch refs/heads/main\n\n`,
    );
  });

  test("a project in a subfolder of the repository lists the repository's bases", async () => {
    const { env } = repositoryWithBranches();
    write(folder, "sub/inner.txt", "x\n");
    commitAll(env, folder, "sub");
    const subfolder = join(folder, "sub");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const { id } = (await client.client.call("projects.add", { path: subfolder })).project;
    const result = await bases(client, id);
    expect(result.local).toEqual([{ branch: "main" }, { branch: "mid" }, { branch: "old" }]);
    expect(result.current.branch).toBe("main");
  });

  test("a folder that is not in a repository is not_a_repository", async () => {
    write(folder, "a.txt", "x\n");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect(await refusal(bases(client, project))).toEqual({
      code: errorCode.notARepository,
      message: notARepositoryMessage,
    });
    expect(notARepositoryMessage).toBe("This project's folder is not in a Git repository");
  });

  test("a project that does not exist is not_found, and the message holds no id", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    expect(await refusal(bases(client, "no-such-project"))).toEqual({
      code: errorCode.notFound,
      message: "No project has this id.",
    });
  });

  test("a server whose PATH has no git answers git_unavailable", async () => {
    repositoryWithBranches();
    const empty = join(root, "empty");
    mkdirSync(empty);
    await start("sessions", { ...serverEnvironment, PATH: empty });
    const client = await connect();
    const project = await addProject(client);
    expect(await refusal(bases(client, project))).toEqual({
      code: errorCode.gitUnavailable,
      message: missingGitMessage,
    });
  });

  test("params of another shape are invalid_params", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    for (const params of [{}, { project: 7 }, { project: "" }, { project: "a".repeat(1000) }]) {
      expect(await refusal(callUnchecked(client, "worktrees.bases", params))).toMatchObject({
        code: errorCode.invalidParams,
      });
    }
  });
});

describe("projects.setWorktreeSettings", () => {
  const change = (client: ProtocolClient, params: object) =>
    callUnchecked(client, "projects.setWorktreeSettings", params);

  test("a new project has the defaults, which a change replaces field by field and a restart keeps", async () => {
    repositoryWithBranches();
    const first = await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect((await bases(client, project)).defaults).toEqual(defaults);

    expect(await change(client, { project, copyIgnored: [".env", "config/*.local.json"] })).toEqual(
      {},
    );
    expect((await bases(client, project)).defaults).toEqual({
      ...defaults,
      copyIgnored: [".env", "config/*.local.json"],
    });

    expect(await change(client, { project, worktreeByDefault: true })).toEqual({});
    expect((await bases(client, project)).defaults).toEqual({
      copyIgnored: [".env", "config/*.local.json"],
      worktreeByDefault: true,
      defaultBase: null,
    });

    const base = { kind: "local", branch: "mid" };
    expect(await change(client, { project, defaultBase: base })).toEqual({});
    const changed = await bases(client, project);
    expect(changed.defaults).toEqual({
      copyIgnored: [".env", "config/*.local.json"],
      worktreeByDefault: true,
      defaultBase: base,
    });
    expect(changed.default).toEqual(base);
    await stop(first);

    await start("sessions", serverEnvironment);
    const later = await connect();
    expect((await bases(later, project)).defaults).toEqual(changed.defaults);
  });

  test("an empty list, a false flag and a null base are values, and null restores the rule", async () => {
    repositoryWithBranches();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    await change(client, {
      project,
      copyIgnored: [".npmrc"],
      worktreeByDefault: true,
      defaultBase: { kind: "local", branch: "old" },
    });
    expect((await bases(client, project)).default).toEqual({ kind: "local", branch: "old" });
    await change(client, { project, copyIgnored: [], worktreeByDefault: false, defaultBase: null });
    const result = await bases(client, project);
    expect(result.defaults).toEqual({
      copyIgnored: [],
      worktreeByDefault: false,
      defaultBase: null,
    });
    expect(result.default).toEqual({
      kind: "remote",
      remote: "origin",
      branch: "main",
      fetch: true,
    });
  });

  test("a stored base that no longer exists is kept as stored and passed over by the default rule", async () => {
    repositoryWithBranches();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    const gone = { kind: "local", branch: "deleted-branch" };
    await change(client, { project, defaultBase: gone });
    const result = await bases(client, project);
    expect(result.defaults.defaultBase).toEqual(gone);
    expect(result.default).toEqual({
      kind: "remote",
      remote: "origin",
      branch: "main",
      fetch: true,
    });
  });

  test("the settings are kept out of the directory, and a change sends no directory change", async () => {
    repositoryWithBranches();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    const before = await entityData(client, "project", project);
    const from = client.events.length;
    await change(client, { project, worktreeByDefault: true, copyIgnored: ["x"] });
    expect((await bases(client, project)).defaults.worktreeByDefault).toBe(true);
    expect(await entityData(client, "project", project)).toEqual(before);
    expect(Object.keys(before).sort()).not.toContain("copyIgnored");
    expect(directoryChanges(client, from)).toEqual([]);
  });

  test("each project has its own settings", async () => {
    repositoryWithBranches();
    const other = join(root, "other");
    initRepository(testGitEnvironment(root), other);
    await start("sessions", serverEnvironment);
    const client = await connect();
    const one = await addProject(client);
    const two = (await client.client.call("projects.add", { path: other })).project.id;
    await change(client, { project: one, worktreeByDefault: true });
    expect((await bases(client, one)).defaults.worktreeByDefault).toBe(true);
    expect((await bases(client, two)).defaults).toEqual(defaults);
  });

  test("a project that does not exist is not_found", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    expect(
      await refusal(change(client, { project: "no-such-project", worktreeByDefault: true })),
    ).toEqual({
      code: errorCode.notFound,
      message: 'No project has the id "no-such-project"',
    });
  });

  test.each([
    ["an entry above the project", { copyIgnored: ["../secret"] }],
    ["an absolute entry", { copyIgnored: ["/etc/passwd"] }],
    ["an entry of .git", { copyIgnored: [".GIT"] }],
    ["an entry inside .git", { copyIgnored: [".git/config"] }],
    ["an entry with **", { copyIgnored: ["a/**/b"] }],
    ["an empty entry", { copyIgnored: [""] }],
    ["an entry with a control character", { copyIgnored: ["a\nb"] }],
    ["an entry over 200 bytes", { copyIgnored: ["a".repeat(201)] }],
    ["31 entries", { copyIgnored: Array.from({ length: 31 }, (_, index) => `f${index}`) }],
    ["a flag that is not a boolean", { worktreeByDefault: "yes" }],
    ["a base of an unknown kind", { defaultBase: { kind: "tag", name: "v1" } }],
    [
      "a base with a branch that starts with a dash",
      { defaultBase: { kind: "local", branch: "-x" } },
    ],
    ["a remote base without its remote", { defaultBase: { kind: "remote", branch: "main" } }],
    ["a good field beside a bad entry", { worktreeByDefault: false, copyIgnored: ["../x"] }],
    ["no setting at all", {}],
    ["a field of another name", { copyIgnore: [".env"] }],
  ])("%s is invalid_params, and nothing changes", async (_, fields) => {
    repositoryWithBranches();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    await change(client, {
      project,
      copyIgnored: ["keep"],
      worktreeByDefault: true,
      defaultBase: { kind: "local", branch: "old" },
    });
    const before = (await bases(client, project)).defaults;
    expect(await refusal(change(client, { project, ...fields }))).toMatchObject({
      code: errorCode.invalidParams,
    });
    expect((await bases(client, project)).defaults).toEqual(before);
  });
});

describe("settings.update with the worktree settings", () => {
  const newSettings = {
    subagentDepth: 4,
    subagentsRunning: 4,
    subagentFailures: 3,
    continueAfterLimit: false,
    snoozeUntilLimit: false,
    worktreeSweep: false,
    worktreeIdleDays: 14,
    allowPortForwardStreams: true,
    agentSettingsAccess: "default",
    agentAnswerScope: "started",
    agentPreferences: {},
    promptSuggestions: true,
    newSessionAgent: null,
    branchNaming: "prefix",
    branchInstructions: "",
    defaultPermissionMode: "full-access",
    defaultProjectTrust: "ask",
  };

  test("the settings entity starts with the defaults", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    expect(await settings(client)).toEqual({
      ...newSettings,
      worktreeFolder: null,
      branchPrefix: "ws/",
    });
  });

  test("a folder and a prefix change the entity for every subscriber, are kept by a restart, and are not written to the log", async () => {
    const chosen = join(root, "chosen-worktrees");
    const first = await start("sessions", serverEnvironment);
    const one = await connect();
    const two = await connect();
    const fromOne = one.events.length;
    const fromTwo = two.events.length;
    expect(
      await one.client.call("settings.update", { worktreeFolder: chosen, branchPrefix: "ada/" }),
    ).toEqual({});
    const expected = { ...newSettings, worktreeFolder: chosen, branchPrefix: "ada/" };
    for (const [client, from] of [
      [one, fromOne],
      [two, fromTwo],
    ] as const) {
      await vi.waitFor(() => expect(directoryChanges(client, from)).toEqual(["settings"]), {
        timeout: 10_000,
      });
      const [change] = client.events
        .slice(from)
        .flatMap((event) => (event.name === "directory.changed" ? event.data.entities : []));
      expect(change).toEqual(expect.objectContaining({ kind: "settings", data: expected }));
    }
    expect(await settings(two)).toEqual(expected);
    expect(first.stderr()).toMatch(/^Set the setting worktreeFolder$/m);
    expect(first.stderr()).toMatch(/^Set the setting branchPrefix$/m);
    expect(first.stderr()).not.toContain(chosen);
    expect(first.stderr()).not.toContain("ada/");
    expect(existsSync(chosen)).toBe(false);
    await stop(first);

    await start("sessions", serverEnvironment);
    expect(await settings(await connect())).toEqual(expected);
  });

  test("null restores the default folder, and an empty prefix is a value", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    await client.client.call("settings.update", {
      worktreeFolder: join(root, "chosen"),
      branchPrefix: "ada/",
    });
    await client.client.call("settings.update", { worktreeFolder: null, branchPrefix: "" });
    expect(await settings(client)).toEqual({
      ...newSettings,
      worktreeFolder: null,
      branchPrefix: "",
    });
  });

  test("one setting changed leaves the other", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    await client.client.call("settings.update", { branchPrefix: "ada/" });
    await client.client.call("settings.update", { defaultProjectTrust: "trusted" });
    expect(await settings(client)).toEqual({
      ...newSettings,
      defaultProjectTrust: "trusted",
      worktreeFolder: null,
      branchPrefix: "ada/",
    });
  });

  test("a folder need not exist, and the server makes none when it is set", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    const missing = join(root, "not", "made", "yet");
    await client.client.call("settings.update", { worktreeFolder: missing });
    expect((await settings(client)).worktreeFolder).toBe(missing);
    expect(existsSync(join(root, "not"))).toBe(false);
  });

  test.each([
    ["a relative folder", { worktreeFolder: "worktrees" }],
    ["an empty folder", { worktreeFolder: "" }],
    ["a folder over 4,096 bytes", { worktreeFolder: `/${"a".repeat(4096)}` }],
    ["a folder with a newline", { worktreeFolder: "/tmp/a\nb" }],
    ["a folder with a NUL", { worktreeFolder: "/tmp/a\u0000b" }],
    ["a folder that is not text", { worktreeFolder: 5 }],
    ["a prefix over 50 bytes", { branchPrefix: `${"a".repeat(50)}/` }],
    ["a prefix that starts with a dash", { branchPrefix: "-x/" }],
    ["a prefix with a space", { branchPrefix: "my team/" }],
    ["a prefix with two dots", { branchPrefix: "a..b/" }],
    ["a prefix that is not text", { branchPrefix: null }],
    ["a good folder beside a bad prefix", { worktreeFolder: "/tmp/ok", branchPrefix: "-x" }],
    ["a bad folder beside a good prefix", { worktreeFolder: "ok", branchPrefix: "ok/" }],
    ["a good trust beside a bad prefix", { defaultProjectTrust: "trusted", branchPrefix: "a b" }],
  ])("%s is invalid_params, and nothing changes", async (_, params) => {
    const server = await start("sessions", serverEnvironment);
    const client = await connect();
    const before = await settings(client);
    const from = client.events.length;
    expect(await refusal(callUnchecked(client, "settings.update", params))).toMatchObject({
      code: errorCode.invalidParams,
    });
    expect(await settings(client)).toEqual(before);
    expect(directoryChanges(client, from)).toEqual([]);
    expect(server.stderr()).not.toContain("Set the setting");
  });
});

describe("projects.add and the worktree folder", () => {
  async function useWorktreeFolder(client: ProtocolClient, path: string): Promise<void> {
    await client.client.call("settings.update", { worktreeFolder: path });
  }

  test("a folder inside the worktree folder, and the worktree folder itself, are not_allowed", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    const worktrees = join(root, "worktrees");
    const made = join(worktrees, "repo", "ws-fix-login");
    mkdirSync(made, { recursive: true });
    await useWorktreeFolder(client, worktrees);
    for (const path of [made, join(worktrees, "repo"), worktrees]) {
      expect(await refusal(client.client.call("projects.add", { path }))).toEqual({
        code: errorCode.notAllowed,
        message: worktreeRefusal,
      });
    }
  });

  test("a folder next to the worktree folder, with a name that starts the same, is added", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    const worktrees = join(root, "worktrees");
    const sibling = join(root, "worktrees-other");
    mkdirSync(worktrees);
    mkdirSync(sibling);
    await useWorktreeFolder(client, worktrees);
    const { project } = await client.client.call("projects.add", { path: sibling });
    expect(project.path).toBe(sibling);
  });

  test("a worktree folder given through a symbolic link, and a project reached through one, are still refused", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    const real = join(root, "worktrees-real");
    const inside = join(real, "repo", "branch");
    mkdirSync(inside, { recursive: true });
    const linkToFolder = join(root, "worktrees-link");
    symlinkSync(real, linkToFolder);
    await useWorktreeFolder(client, linkToFolder);
    for (const path of [inside, join(linkToFolder, "repo", "branch")]) {
      expect(await refusal(client.client.call("projects.add", { path }))).toEqual({
        code: errorCode.notAllowed,
        message: worktreeRefusal,
      });
    }
    const outsideLink = join(root, "link-into-worktrees");
    symlinkSync(inside, outsideLink);
    expect(await refusal(client.client.call("projects.add", { path: outsideLink }))).toEqual({
      code: errorCode.notAllowed,
      message: worktreeRefusal,
    });
  });

  test("changing the folder moves the refusal, and null puts it back at the default folder", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    const first = join(root, "first");
    const second = join(root, "second");
    mkdirSync(join(first, "x"), { recursive: true });
    mkdirSync(join(second, "y"), { recursive: true });
    await useWorktreeFolder(client, first);
    expect(await refusal(client.client.call("projects.add", { path: join(first, "x") }))).toEqual({
      code: errorCode.notAllowed,
      message: worktreeRefusal,
    });
    await useWorktreeFolder(client, second);
    expect(
      (await client.client.call("projects.add", { path: join(first, "x") })).project.path,
    ).toBe(join(first, "x"));
    expect(await refusal(client.client.call("projects.add", { path: join(second, "y") }))).toEqual({
      code: errorCode.notAllowed,
      message: worktreeRefusal,
    });
    await client.client.call("settings.update", { worktreeFolder: null });
    expect(
      (await client.client.call("projects.add", { path: join(second, "y") })).project.path,
    ).toBe(join(second, "y"));
  });

  test("a project added before the folder was chosen stays", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    await useWorktreeFolder(client, root);
    const { entities } = await client.client.call("directory.subscribe", {});
    expect(entities.some((entity) => entity.kind === "project" && entity.id === project)).toBe(
      true,
    );
    expect(await refusal(client.client.call("projects.add", { path: join(root, "home") }))).toEqual(
      { code: errorCode.notAllowed, message: worktreeRefusal },
    );
  });
});

describe("migration 9", () => {
  test("a database at version 8 is backed up and migrated, its projects keep their data and take the default copy list", async () => {
    const old = await start("real-eight", serverEnvironment);
    await stop(old);
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    commitOn(env, folder, "2022-01-01T00:00:00Z", "one.txt");
    const second = join(root, "second");
    initRepository(env, second);
    commitOn(env, second, "2022-01-01T00:00:00Z", "two.txt");

    const dbPath = join(dataDir, "server.db");
    const before = new DatabaseSync(dbPath);
    expect(before.prepare("PRAGMA user_version").get()?.user_version).toBe(8);
    const insert = before.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)",
    );
    const one = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const two = "5d2e3f4a-6b7c-4d8e-9fa0-1b2c3d4e5f6a";
    insert.run(one, "project", folder, "trusted");
    insert.run(two, "second", second, "untrusted");
    const columns = before
      .prepare("PRAGMA table_info(projects)")
      .all()
      .map((column) => String(column.name));
    expect(columns).not.toContain("copy_ignored");
    const rows = before.prepare(`SELECT ${columns.join(", ")} FROM projects ORDER BY id`).all();
    expect(rows).toHaveLength(2);
    before.close();

    const server = await start("sessions", serverEnvironment);
    expect(server.stderr()).toContain("Running migration 9: add the worktree settings of projects");
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v8-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0] ?? ""), { readOnly: true });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(8);
    expect(
      backup
        .prepare("PRAGMA table_info(projects)")
        .all()
        .map((column) => String(column.name)),
    ).toEqual(columns);
    backup.close();

    const migrated = new DatabaseSync(dbPath, { readOnly: true });
    expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(
      latestVersion(migrations),
    );
    expect(
      migrated.prepare(`SELECT ${columns.join(", ")} FROM projects ORDER BY id`).all(),
    ).toEqual(rows);
    expect(
      migrated
        .prepare("SELECT copy_ignored, worktree_by_default, default_base FROM projects ORDER BY id")
        .all(),
    ).toEqual([
      { copy_ignored: '[".env",".env.*"]', worktree_by_default: 0, default_base: null },
      { copy_ignored: '[".env",".env.*"]', worktree_by_default: 0, default_base: null },
    ]);
    migrated.close();

    const client = await connect();
    for (const project of [one, two]) {
      expect((await bases(client, project)).defaults).toEqual(defaults);
    }
    expect(await entityData(client, "project", one)).toMatchObject({
      name: "project",
      path: folder,
      trust: "trusted",
    });
  });

  test("a new project starts with the default copy list, and a change is stored as JSON text", async () => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    commitOn(env, folder, "2022-01-01T00:00:00Z", "one.txt");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    const stored = () => {
      const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
      try {
        return db
          .prepare(
            "SELECT copy_ignored, worktree_by_default, default_base FROM projects WHERE id = ?",
          )
          .get(project);
      } finally {
        db.close();
      }
    };
    expect(stored()).toEqual({
      copy_ignored: '[".env",".env.*"]',
      worktree_by_default: 0,
      default_base: null,
    });
    await client.client.call("projects.setWorktreeSettings", {
      project,
      copyIgnored: [".npmrc", "a/*.json"],
      worktreeByDefault: true,
      defaultBase: { kind: "local", branch: "main" },
    });
    expect(stored()).toEqual({
      copy_ignored: '[".npmrc","a/*.json"]',
      worktree_by_default: 1,
      default_base: '{"kind":"local","branch":"main"}',
    });
    await client.client.call("projects.setWorktreeSettings", { project, defaultBase: null });
    expect(stored()).toMatchObject({ default_base: null, worktree_by_default: 1 });
  });
});
