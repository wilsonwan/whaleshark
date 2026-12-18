import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { commitAll, git, testGitEnvironment, write } from "../apps/server/src/git-test-support";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
  type ProtocolClient,
} from "../apps/server/src/test-support";
import { createGitServerSource, type GitServerSource } from "../apps/web/src/git/server-source";
import type { GitStatus } from "../apps/web/src/git/source";
import { connectDesktop, live, status, until, type Desktop } from "./desktop-support";

let folder: { path: string; remove: () => Promise<void> };
let desktop: Desktop | undefined;
let source: GitServerSource | undefined;
let client: ProtocolClient | undefined;

beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(async () => {
  source?.close();
  source = undefined;
  desktop?.close();
  desktop = undefined;
  client?.close();
  client = undefined;
  killStartedServers();
  await folder.remove();
});
afterAll(removeIsolatedEnvironment);

const repositoryOf = (value: GitStatus) => {
  if (!value.repository) throw new Error("The folder is not a repository");
  return value.repository;
};

describe("Git through a real server", () => {
  test("reads a session's status, stages a file, commits it, pushes it and sees the upstream even", async () => {
    const root = realpathSync(folder.path);
    const env = testGitEnvironment(root);
    const remote = join(root, "remote.git");
    const work = join(root, "project");
    const dataDir = join(root, "data");
    const socketPath = join(dataDir, "server.sock");
    mkdirSync(remote);
    git(env, remote, "init", "-q", "--bare");
    git(env, root, "clone", "-q", remote, work);
    write(work, "a.txt", "one\ntwo\nthree\n");
    commitAll(env, work, "First");
    git(env, work, "push", "-q", "-u", "origin", "main");
    write(work, "a.txt", "one\n2\nthree\n");
    write(work, "notes.txt", "fresh\n");

    const server = startTestServer("sessions", ["run", "--data-dir", dataDir], {
      env: { HOME: env.HOME!, GIT_CONFIG_NOSYSTEM: "1" },
    });
    await server.waitForLog(/^Listening on /m);
    client = await connectProtocolClient(socketPath);
    const { project } = await client.client.call("projects.add", { path: work });
    await client.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
    const { session } = await client.client.call("sessions.start", {
      project: project.id,
      agent: "fake",
    });

    desktop = connectDesktop(socketPath);
    source = createGitServerSource(desktop.server);
    await live(desktop);
    await until(() => source!.connection() !== null, "the Git source to be connected");
    const { state } = status(desktop);
    expect(source.connection()).toBe(state.state === "connected" ? state.connection : null);

    const first = await source.status(session.id);
    if (!first.ok) throw new Error(first.failure.message);
    expect(first.value.folder).toBe(work);
    expect(repositoryOf(first.value)).toMatchObject({
      root: work,
      branch: "main",
      upstream: { name: "origin/main", gone: false, ahead: 0, behind: 0 },
      operation: null,
      counts: { conflicted: 0, staged: 0, unstaged: 1, untracked: 1 },
    });
    expect(repositoryOf(first.value).entries.map((entry) => entry.path)).toEqual([
      "a.txt",
      "notes.txt",
    ]);

    const diff = await source.diff(session.id, { path: "a.txt", side: "unstaged" });
    expect(diff).toMatchObject({ ok: true, value: { shown: true, added: 1, removed: 1 } });

    const nothing = await source.commit(session.id, "Nothing yet");
    expect(nothing).toEqual({
      ok: false,
      failure: { code: "nothing_to_commit", message: "Nothing is staged. Stage files first." },
    });

    const staged = await source.stage(session.id, { paths: ["notes.txt"] });
    if (!staged.ok || !staged.value.status) throw new Error("The stage did not give a status");
    expect(repositoryOf(staged.value.status)).toMatchObject({
      counts: { staged: 1, unstaged: 1, untracked: 0 },
    });

    const committed = await source.commit(session.id, "Add notes");
    if (!committed.ok || !committed.value.status) throw new Error("The commit did not succeed");
    expect(committed.value.commit).toBe(git(env, work, "rev-parse", "HEAD").trim());
    expect(repositoryOf(committed.value.status)).toMatchObject({
      head: committed.value.commit,
      upstream: { ahead: 1, behind: 0 },
      counts: { staged: 0, unstaged: 1, untracked: 0 },
    });

    const pushed = await source.push(session.id);
    if (!pushed.ok || !pushed.value.status) throw new Error("The push did not succeed");
    expect(pushed.value).toMatchObject({ remote: "origin", branch: "main" });
    expect(repositoryOf(pushed.value.status).upstream).toEqual({
      name: "origin/main",
      gone: false,
      ahead: 0,
      behind: 0,
    });
    expect(git(env, remote, "rev-parse", "main").trim()).toBe(committed.value.commit);

    const again = await source.status(session.id);
    if (!again.ok) throw new Error(again.failure.message);
    expect(repositoryOf(again.value).upstream).toMatchObject({ ahead: 0, behind: 0 });
  }, 120_000);
});
