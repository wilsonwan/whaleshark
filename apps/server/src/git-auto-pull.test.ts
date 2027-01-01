import { gitAutoPullFeature } from "@whaleshark/protocol";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { AgentRecords, prepareRecordsFolder } from "./agent-records.ts";
import { gitRunner, type RunGit } from "./git-run.ts";
import { commitAll, git, gitExitCode, testGitEnvironment, write } from "./git-test-support.ts";
import { finishWork } from "./server.ts";
import type { Call, StopWork } from "./methods.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { testAdapter, TestClock } from "./test-sessions.ts";

const call = {} as Call;
call.features = [gitAutoPullFeature];
const branch = "trunk";

function setup({ partial = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ws-auto-pull-")));
  const env = testGitEnvironment(root);
  const remote = join(root, "remote.git");
  const repo = join(root, "repo");
  const other = join(root, "other");
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  const local = (...args: string[]) => git(env, repo, ...args);
  const push = (file = "incoming", text = "new") => {
    write(other, file, text);
    commitAll(env, other);
    git(env, other, "push", "-qu", "origin", branch);
    return git(env, other, "rev-parse", "HEAD");
  };
  git(env, root, "init", "-q", "--bare", "-b", branch, remote);
  git(env, root, "clone", "-q", remote, other);
  write(other, ".gitignore", "cache\n");
  push("tracked", "base");
  if (partial) {
    git(env, remote, "config", "uploadpack.allowFilter", "true");
    git(env, root, "clone", "-q", "--filter=blob:none", pathToFileURL(remote).href, repo);
  } else git(env, root, "clone", "-q", remote, repo);
  const db = memoryDatabase();
  const project = "folder";
  db.prepare("INSERT INTO projects(id, name, path, trust) VALUES (?, 'Folder', ?, 'trusted')").run(
    project,
    repo,
  );
  const clock = new TestClock();
  const records = prepareRecordsFolder(dataDir);
  const processes = new AgentRecords({ folder: records, log: () => {} });
  const run = gitRunner({ environment: async () => env, clock, processes });
  const fetching = {
    during: async (_signal?: AbortSignal) => {},
    password: false,
    incompleteStatus: false,
    calls: 0,
  };
  const runGit: RunGit = async (command) => {
    if (fetching.incompleteStatus && command.args[0] === "status")
      return { code: 0, stdout: Buffer.alloc(0), cut: true, stderr: "" };
    if (command.args[0] === "fetch" && command.cwd === repo) {
      fetching.calls++;
      await fetching.during(command.signal);
    }
    if (fetching.password && command.args[0] === "fetch")
      return run({
        ...command,
        args: ["credential", "fill"],
        input: Buffer.from("protocol=https\nhost=example.invalid\n\n"),
      });
    return run(command);
  };
  const stops: StopWork[] = [];
  const close = () => finishWork(stops.splice(0), clock);
  onTestFinished(async () => {
    await close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  function start() {
    const directory = new Directory();
    const agent = testAdapter();
    const handlers = setupHandlers({
      db,
      directory,
      sessionClock: clock,
      adapters: [agent.adapter],
      runGit,
      home: env.HOME,
      dataDir,
      environment: async () => env,
      onStop: (stop) => stops.push(stop),
    });
    const data = () => directory.get("project", project)!.data;
    const result = async (expected: string, ms = 1000) => {
      clock.advance(ms);
      await vi.waitFor(() => expect(data().gitAutoPullStatus?.state).toBe(expected));
      return data().gitAutoPullStatus;
    };
    return {
      handlers,
      report: agent.report,
      directory,
      data,
      result,
      computer: (gitAutoPull: boolean) => handlers["settings.update"]({ gitAutoPull }, call),
      folder: (gitAutoPull: boolean | null) =>
        handlers["projects.setChoices"]({ project, gitAutoPull }, call),
      work: async (path: string) => {
        const id = (await handlers["projects.add"]({ path }, call)).project.id;
        await handlers["projects.setTrust"]({ project: id, trust: "trusted" }, call);
        const session = (await handlers["sessions.start"]({ project: id, agent: "test" }, call))
          .session.id;
        await handlers["sessions.send"]({ session, text: "Work here" }, call);
        await vi.waitFor(() => expect(agent.opened[0]?.turns).toHaveLength(1));
      },
    };
  }
  const snapshot = () => ({
    head: local("rev-parse", "HEAD"),
    index: readFileSync(join(repo, ".git/index")),
    status: local("--no-optional-locks", "status", "--porcelain"),
    tracked: readFileSync(join(repo, "tracked"), "utf8"),
    stash: local("stash", "list"),
  });
  return {
    start,
    close,
    records,
    root,
    env,
    remote,
    repo,
    other,
    local,
    push,
    clock,
    fetching,
    snapshot,
  };
}

test("off by default, explicit choices survive unrelated writes and restart, null follows this computer", async () => {
  const { local, push, start, close, clock } = setup();
  let server = start();
  const original = local("rev-parse", "HEAD");
  const pushed = push();
  clock.advance(60_000);
  expect(server.data().gitAutoPullStatus).toBeUndefined();
  expect(local("rev-parse", "HEAD")).toBe(original);
  await server.folder(true);
  expect(await server.result("updated")).toEqual({ state: "updated", branch, behind: 0 });
  expect(local("rev-parse", "HEAD")).toBe(pushed);
  await server.folder(false);
  await server.computer(true);
  await server.handlers["projects.setChoices"]({ project: "folder", startMode: "ask" }, {} as Call);
  await server.handlers["settings.update"]({ keepAwake: false }, {} as Call);
  expect(server.data().gitAutoPullStatus).toBeUndefined();
  await close();
  server = start();
  const second = push("next");
  clock.advance(60_000);
  expect(server.data().gitAutoPull).toBe(false);
  expect(local("rev-parse", "HEAD")).toBe(pushed);
  await server.folder(null);
  await close();
  server = start();
  expect(server.data().gitAutoPull).toBeUndefined();
  await server.result("updated");
  expect(local("rev-parse", "HEAD")).toBe(second);
  await server.result("current", 30_000);
  const third = push("third");
  await server.result("updated", 30_000);
  expect(local("rev-parse", "HEAD")).toBe(third);
  await server.computer(false);
  expect(server.data().gitAutoPullStatus).toBeUndefined();
});

test("both writes require negotiation", async () => {
  const { handlers } = setup().start();
  expect(() => handlers["settings.update"]({ gitAutoPull: true }, {} as Call)).toThrow();
  await expect(
    handlers["projects.setChoices"]({ project: "folder", gitAutoPull: false }, {} as Call),
  ).rejects.toThrow();
});

test.each([
  ["hidden", "changes"],
  ["skip-worktree", "changes"],
  ["staged", "changes"],
  ["unstaged", "changes"],
  ["untracked", "untracked"],
  ["collision", "changes"],
  ["conflict", "operation"],
  ["local", "local-commits"],
  ["divergence", "diverged"],
  ["branch", "other-branch"],
  ["upstream", "no-upstream"],
  ["lock", "git-busy"],
])("preserves the checkout and stash with %s", async (kind, reason) => {
  const { repo, env, local, push, start, snapshot } = setup();
  write(repo, "tracked", "saved");
  local("stash", "push");
  if (kind === "conflict") {
    local("switch", "-c", "conflicting");
    write(repo, "tracked", "competing");
    commitAll(env, repo);
    local("switch", branch);
  }
  if (["staged", "unstaged", "local", "divergence", "conflict"].includes(kind))
    write(repo, "tracked", "mine");
  if (kind === "hidden" || kind === "skip-worktree") {
    local("update-index", kind === "hidden" ? "--assume-unchanged" : "--skip-worktree", "tracked");
    write(repo, "tracked", "mine");
  }
  if (kind === "staged") local("add", "tracked");
  if (kind === "untracked") write(repo, "scratch", "mine");
  if (kind === "lock") write(repo, ".git/index.lock");
  if (kind === "collision") write(repo, "cache", "mine");
  if (["local", "divergence", "conflict"].includes(kind)) commitAll(env, repo);
  if (kind === "conflict") expect(gitExitCode(env, repo, "merge", "conflicting")).toBe(1);
  if (kind === "branch") local("switch", "-c", "topic", "--track", "origin/trunk");
  if (kind === "upstream") local("branch", "--unset-upstream");
  if (kind === "collision") push(".gitignore", "");
  if (kind !== "local") push(kind === "collision" ? "cache" : "incoming");
  const before = snapshot();
  const server = start();
  await server.computer(true);
  const status = await server.result("skipped");
  expect(status?.reason).toBe(reason);
  expect(snapshot()).toEqual(before);
  if (kind === "collision") expect(readFileSync(join(repo, "cache"), "utf8")).toBe("mine");
  if (kind === "untracked") {
    expect(status?.behind).toBe(1);
    expect(readFileSync(join(repo, "scratch"), "utf8")).toBe("mine");
    rmSync(join(repo, "scratch"));
    await server.result("updated", 30_000);
    expect(readFileSync(join(repo, "incoming"), "utf8")).toBe("new");
  }
});

test.each([false, true])(
  "an active turn blocks only its checkout, independent = %s",
  async (independent) => {
    const { start, root, repo, push, local } = setup();
    const folder = independent ? join(root, "linked") : join(repo, "sub");
    if (independent) local("worktree", "add", "-b", "work", folder);
    else mkdirSync(folder);
    const server = start();
    await server.work(folder);
    const tip = push();
    await server.folder(true);
    if (independent) {
      await server.result("updated");
      expect(local("rev-parse", "HEAD")).toBe(tip);
    } else {
      expect(await server.result("skipped")).toMatchObject({ reason: "agent-working", behind: 1 });
      expect(local("rev-parse", "HEAD")).not.toBe(tip);
    }
  },
);

test("work left running in a subfolder after the turn ends blocks the update until it finishes", async () => {
  const { start, repo, push, local } = setup();
  const folder = join(repo, "sub");
  mkdirSync(folder);
  const server = start();
  await server.work(folder);
  server.report({ type: "background-files", running: true });
  server.report({ type: "turn-ended", outcome: "done" });
  const tip = push();
  await server.folder(true);
  expect(await server.result("skipped")).toMatchObject({ reason: "agent-working", behind: 1 });
  expect(local("rev-parse", "HEAD")).not.toBe(tip);
  server.report({ type: "background-files", running: false });
  await server.result("updated", 30_000);
  expect(local("rev-parse", "HEAD")).toBe(tip);
});

test.each(["disable", "switch", "dirty", "upstream", "agent"])(
  "rechecks after %s during fetch",
  async (action) => {
    const { start, local, push, repo, fetching, clock, snapshot } = setup();
    const server = start();
    push();
    let before: ReturnType<typeof snapshot> | undefined;
    fetching.during = async () => {
      if (action === "disable") await server.computer(false);
      if (action === "switch") local("switch", "-c", "other");
      if (action === "dirty") write(repo, "tracked", "changed");
      if (action === "upstream") local("branch", "--unset-upstream");
      if (action === "agent") {
        const folder = join(repo, "sub");
        mkdirSync(folder);
        await server.work(folder);
      }
      before = snapshot();
    };
    await server.computer(true);
    clock.advance(500);
    await vi.waitFor(() => expect(before).toBeDefined());
    await vi.waitFor(() =>
      expect(server.data().gitAutoPullStatus?.state).toBe(
        action === "disable" ? undefined : "skipped",
      ),
    );
    expect(snapshot()).toEqual(before);
  },
);

test("a password request fails quietly without running askpass or giving the address", async () => {
  const { start, local, root, env, fetching } = setup();
  const prompt = join(root, "prompt");
  env.GIT_ASKPASS = prompt;
  local("config", "core.askPass", prompt);
  write(root, "prompt", '#!/bin/sh\ntouch "$HOME/asked"\n');
  chmodSync(prompt, 0o755);
  fetching.password = true;
  const server = start();
  await server.folder(true);
  expect(await server.result("failed")).toMatchObject({ reason: "authentication" });
  expect(existsSync(join(env.HOME!, "asked"))).toBe(false);
  fetching.password = false;
  expect(await server.result("current", 30_000)).toEqual({ state: "current", branch, behind: 0 });
});

test("a slow download gets its own time and leaves time to verify the checkout", async () => {
  const { start, local, push, fetching, clock } = setup();
  const tip = push();
  const server = start();
  fetching.during = async () => clock.advance(34_000);
  await server.folder(true);
  expect(await server.result("updated")).toEqual({ state: "updated", branch, behind: 0 });
  expect(local("rev-parse", "HEAD")).toBe(tip);
});

test("a timed out download waits before retrying and a success restores normal checks", async () => {
  const { start, push, fetching, clock, local } = setup();
  const tip = push();
  const server = start();
  const schedule = vi.spyOn(clock, "setTimeout");
  onTestFinished(() => schedule.mockRestore());
  fetching.during = async () => clock.advance(120_000);
  await server.folder(true);
  expect(await server.result("failed")).toMatchObject({ reason: "remote" });
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 60_000);
  clock.advance(60_000);
  await vi.waitFor(() => {
    expect(fetching.calls).toBe(2);
    expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 120_000);
  });
  fetching.during = async () => {};
  await server.result("updated", 120_000);
  expect(fetching.calls).toBe(3);
  expect(local("rev-parse", "HEAD")).toBe(tip);
  await server.result("current", 30_000);
});

test("a slow checkout does not overlap, block another folder or survive shutdown", async () => {
  const { root, remote, env, fetching, start, clock, close, push } = setup();
  const fast = join(root, "fast");
  git(env, root, "clone", "-q", remote, fast);
  const server = start();
  const project = (await server.handlers["projects.add"]({ path: fast }, call)).project.id;
  await server.handlers["projects.setTrust"]({ project, trust: "trusted" }, call);
  const tip = push();
  let cancelled = false;
  fetching.during = (signal) =>
    new Promise<void>((resolve) => {
      signal!.addEventListener("abort", () => {
        cancelled = true;
        resolve();
      });
    });
  await server.computer(true);
  clock.advance(1000);
  await vi.waitFor(() => {
    expect(fetching.calls).toBe(1);
    expect(server.directory.get("project", project)?.data.gitAutoPullStatus?.state).toBe("updated");
  });
  expect(git(env, fast, "rev-parse", "HEAD")).toBe(tip);
  clock.advance(30_000);
  await vi.waitFor(() =>
    expect(server.directory.get("project", project)?.data.gitAutoPullStatus?.state).toBe("current"),
  );
  expect(fetching.calls).toBe(1);
  await close();
  expect(cancelled).toBe(true);
});

test("a cloned remote can advertise both HEAD and its own origin/HEAD", async () => {
  const { env, repo, other, local, start } = setup();
  git(env, other, "remote", "set-head", "origin", branch);
  local("remote", "set-url", "origin", other);
  write(other, "incoming", "new");
  commitAll(env, other);
  const tip = git(env, other, "rev-parse", "HEAD");
  const advertised = local("ls-remote", "--symref", "origin", "HEAD");
  expect(advertised).toContain("\trefs/remotes/origin/HEAD\n");
  write(repo, "tracked", "mine");
  const server = start();
  await server.folder(true);
  expect(await server.result("skipped")).toMatchObject({ reason: "changes", behind: 1 });
  write(repo, "tracked", "base");
  expect(await server.result("updated", 30_000)).toMatchObject({ branch, behind: 0 });
  expect(local("rev-parse", "HEAD")).toBe(tip);
});

test("a missing remote HEAD overrides a stale local default and a partial status cannot authorize a merge", async () => {
  const { env, remote, local, start, fetching, snapshot, push } = setup();
  push();
  const before = snapshot();
  git(env, remote, "symbolic-ref", "HEAD", "refs/heads/gone");
  expect(local("symbolic-ref", "refs/remotes/origin/HEAD").trim()).toBe(
    "refs/remotes/origin/trunk",
  );
  const server = start();
  await server.computer(true);
  expect(await server.result("skipped")).toMatchObject({ reason: "unknown-default" });
  git(env, remote, "symbolic-ref", "HEAD", "refs/heads/trunk");
  fetching.incompleteStatus = true;
  expect(await server.result("failed", 30_000)).toMatchObject({ reason: "git" });
  expect(snapshot()).toEqual(before);
});

test("trust, archive and linked worktrees exclude checkouts from automatic fetches", async () => {
  const { local, start, root, fetching, push, clock } = setup();
  const linked = join(root, "linked");
  local("worktree", "add", "-b", "work", linked);
  const server = start();
  const project = (await server.handlers["projects.add"]({ path: linked }, call)).project.id;
  await server.handlers["projects.setTrust"]({ project, trust: "trusted" }, call);
  await server.handlers["projects.setTrust"]({ project: "folder", trust: "untrusted" }, call);
  push();
  await server.computer(true);
  expect(await server.result("skipped")).toMatchObject({ reason: "unavailable" });
  await vi.waitFor(() =>
    expect(server.directory.get("project", project)?.data.gitAutoPullStatus).toMatchObject({
      state: "skipped",
      reason: "unavailable",
    }),
  );
  await server.handlers["projects.setArchived"]({ id: "folder", archived: true }, call);
  await server.handlers["projects.setTrust"]({ project: "folder", trust: "trusted" }, call);
  clock.advance(30_000);
  expect(server.data().gitAutoPullStatus).toBeUndefined();
  expect(fetching.calls).toBe(0);
});

test.each(["check deadline", "shutdown", "manual Pull at shutdown"])(
  "finishes the checkout across %s",
  async (event) => {
    const { env, repo, other, local, push, start, clock, close, records, fetching } = setup();
    local(
      "config",
      "filter.wait.smudge",
      'touch "$HOME/started"; while [ ! -e "$HOME/go" ]; do sleep 0.01; done; cat',
    );
    write(other, ".gitattributes", "incoming filter=wait\n");
    const tip = push();
    const server = start();
    const target = { project: "folder" };
    const manual = event === "manual Pull at shutdown";
    const pull = manual ? server.handlers["git.pull"]({ target }, call) : undefined;
    if (!pull) {
      fetching.during = async () => clock.advance(19_500);
      await server.folder(true);
      clock.advance(500);
    }
    let stopping: Promise<void> | undefined;
    let stopped = false;
    try {
      await vi.waitFor(() => expect(existsSync(join(env.HOME!, "started"))).toBe(true));
      if (event !== "check deadline") {
        expect(existsSync(join(repo, ".git/index.lock"))).toBe(true);
        expect(readdirSync(records)).toHaveLength(1);
        stopping = close().then(() => {
          stopped = true;
        });
        clock.advance(12_000);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(stopped).toBe(false);
      } else clock.advance(101_000);
    } finally {
      write(env.HOME!, "go");
      await pull;
    }
    if (stopping) await stopping;
    else await vi.waitFor(() => expect(server.data().gitAutoPullStatus?.state).toBe("updated"));
    expect(readdirSync(records)).toEqual([]);
    expect(existsSync(join(repo, ".git/index.lock"))).toBe(false);
    expect(local("rev-parse", "HEAD")).toBe(tip);
    expect(local("status", "--porcelain")).toBe("");
    expect(readFileSync(join(repo, "incoming"), "utf8")).toBe("new");
    if (pull) {
      const restarted = start();
      write(repo, "tracked", "changed");
      await restarted.handlers["git.stage"]({ target, paths: ["tracked"] }, call);
      expect(local("diff", "--cached", "--name-only").trim()).toBe("tracked");
    }
  },
);

test("an advance retrieves missing file contents in a blobless clone", async () => {
  const { repo, local, push, start } = setup({ partial: true });
  expect(local("config", "remote.origin.partialclonefilter").trim()).toBe("blob:none");
  const tip = push();
  const server = start();
  await server.folder(true);
  await server.result("updated");
  expect(local("rev-parse", "HEAD")).toBe(tip);
  expect(readFileSync(join(repo, "incoming"), "utf8")).toBe("new");
});

test("a rewritten upstream reports divergence and distance without moving the checkout", async () => {
  const { env, other, local, push, snapshot, start } = setup();
  push();
  local("pull", "--ff-only");
  const before = snapshot();
  git(env, other, "commit", "--amend", "-qm", "replacement");
  git(env, other, "push", "--force-with-lease", "origin", branch);
  const server = start();
  await server.folder(true);
  expect(await server.result("skipped")).toMatchObject({ reason: "diverged", behind: 1 });
  expect(snapshot()).toEqual(before);
});

test("a symbolic tracking ref cannot redirect a fetch into a local branch", async () => {
  const { local, push, start, snapshot } = setup();
  local("branch", "keep");
  local("symbolic-ref", "refs/remotes/origin/trunk", "refs/heads/keep");
  const before = snapshot();
  push();
  const server = start();
  await server.folder(true);
  expect(await server.result("skipped")).toMatchObject({ reason: "git-busy" });
  expect(local("rev-parse", "keep")).toBe(before.head);
  expect(snapshot()).toEqual(before);
});

test.each(["untracked file", "active agent"])("equal tips are current with an %s", async (kind) => {
  const { repo, start } = setup();
  const server = start();
  if (kind === "untracked file") write(repo, "scratch", "mine");
  else {
    const sub = join(repo, "sub");
    mkdirSync(sub);
    await server.work(sub);
  }
  await server.folder(true);
  expect(await server.result("current")).toEqual({ state: "current", branch, behind: 0 });
});

test("a clean sparse checkout advances and keeps omitted paths out of the folder", async () => {
  const { local, repo, push, start } = setup();
  push("outside/old");
  local("pull", "--ff-only");
  local("sparse-checkout", "set", "--cone", "inside");
  expect(local("ls-files", "-v")).toContain("S outside/old");
  const tip = push("inside/new");
  const server = start();
  await server.folder(true);
  await server.result("updated");
  expect(local("rev-parse", "HEAD")).toBe(tip);
  expect(existsSync(join(repo, "outside/old"))).toBe(false);
  expect(readFileSync(join(repo, "inside/new"), "utf8")).toBe("new");
});
