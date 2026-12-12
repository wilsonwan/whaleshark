import { existsSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedParams } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { token } from "./forge-test-support.ts";
import { write } from "./git-test-support.ts";
import type { Call } from "./methods.ts";
import {
  closed,
  commit,
  input,
  none,
  open,
  prepare,
  pull,
  pulls,
} from "./pull-request-test-support.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, root, useSessionServers } from "./test-session-server.ts";
import { testAdapter } from "./test-sessions.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

async function setup(installed = true) {
  const scene = prepare(installed);
  const { gh, env } = scene;
  const directory = new Directory();
  const db = memoryDatabase();
  const logs: string[] = [];
  const failed: unknown[] = [];
  const agent = testAdapter();
  const handlers = setupHandlers({
    db,
    directory,
    dataDir,
    home,
    sessionClock: gh.clock,
    adapters: [agent.adapter],
    environment: async () => env,
    log: (line) => logs.push(line),
    fail: (error) => failed.push(error),
  });
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: folder }, call)).project.id;
  const start = async () =>
    (await handlers["sessions.start"]({ project, agent: "test" }, call)).session.id;
  const session = await start();
  const get = () => handlers["pullRequests.get"]({ session }, call);
  const refresh = (force = false, id = session) =>
    handlers["pullRequests.refresh"]({ session: id, force }, call);
  const publish = (extra: Partial<ParsedParams<"pullRequests.publish">> = {}) =>
    handlers["pullRequests.publish"]({ session, ...input, ...extra }, call);
  const wait = () =>
    vi.waitFor(() => expect(logs.some((line) => line.includes("(publish) ended"))).toBe(true), {
      timeout: 10000,
    });
  return {
    ...scene,
    clock: gh.clock,
    db,
    logs,
    failed,
    handlers,
    call,
    session,
    project,
    start,
    get,
    refresh,
    publish,
    wait,
    directory,
  };
}

test("get reads only Git and storage, including the worktree base when its remote matches", async () => {
  const { gh, get, run, handlers, call, db, project } = await setup();
  expect(await get()).toEqual({
    branch: "topic",
    suggestedBase: null,
    repository: { forge: "github", owner: "acme", name: "widget" },
    upstream: false,
    pullRequest: null,
  });
  run("push", "-u", "origin", "topic");
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  expect(await get()).toMatchObject({ upstream: true, suggestedBase: "main" });
  run("push", "origin", "topic:release");
  const {
    session: { id: session },
  } = await handlers["sessions.start"](
    {
      project,
      agent: "test",
      worktree: {
        branch: "work",
        base: { kind: "remote", remote: "origin", branch: "release", fetch: false },
      },
    },
    call,
  );
  const read = () => handlers["pullRequests.get"]({ session }, call);
  expect((await read()).suggestedBase).toBe("release");
  run("remote", "add", "other", "git@github.com:other/other.git");
  run("config", "branch.work.pushRemote", "other");
  expect(await read()).toMatchObject({ repository: { owner: "other" }, suggestedBase: null });
  run("switch", "--detach");
  expect(await get()).toMatchObject({ branch: null, upstream: false, suggestedBase: "main" });
  for (const state of ["missing", "removed"]) {
    db.prepare("UPDATE worktrees SET state=? WHERE session_id=?").run(state, session);
    for (const action of [
      read,
      () => handlers["pullRequests.refresh"]({ session }, call),
      () => handlers["pullRequests.publish"]({ session, ...input }, call),
    ]) {
      await expect(action()).rejects.toMatchObject({
        code: "worktree_" + state,
        message: expect.not.stringContaining(root),
      });
    }
  }
  expect(gh.calls()).toHaveLength(0);
});

test.each(["closed", "merged"])(
  "an open link follows its original repository until %s on a different branch",
  async (state) => {
    const { gh, answers, directory, run, start, refresh, get, clock, db, session } = await setup();
    const other = await start();
    const before = directory.seq;
    gh.answer(none, { ...answers, [open()]: { json: [pull] } });
    const first = await refresh();
    expect(first.pullRequest).toMatchObject({
      number: 42,
      linkedBy: "branch",
      checkedAt: clock.now(),
    });
    expect((await refresh(false, other)).pullRequest).toEqual(first.pullRequest);
    expect(directory.seq).toBe(before + 2);
    run("remote", "set-url", "origin", "git@github.com:different/widget.git");
    clock.advance(15000);
    gh.answer(none, { [pulls + "/42"]: { json: { ...pull, title: "New title" } } });
    expect((await refresh()).pullRequest).toMatchObject({
      title: "New title",
      checkedAt: clock.now(),
    });
    expect(directory.seq).toBe(before + 2);
    expect(
      db.prepare("SELECT linked_at FROM session_pull_requests WHERE session_id=?").get(session)
        ?.linked_at,
    ).toBe(first.pullRequest?.checkedAt);
    const ended = { ...pull, state: "closed", merged_at: state === "merged" ? "today" : null };
    gh.answer(none, { [pulls + "/42"]: { json: ended } });
    const last = await refresh(true);
    expect(last.pullRequest?.state).toBe(state);
    expect((await refresh(true)).pullRequest).toEqual(last.pullRequest);
    run("remote", "set-url", "origin", "git@github.com:acme/widget.git");
    run("switch", "-c", "next");
    gh.answer({ json: [] });
    expect((await refresh(true)).pullRequest).toEqual(last.pullRequest);
    expect(directory.seq).toBe(before + 3);
    gh.answer(none, {
      [open("next")]: { json: [{ ...pull, number: 43, head: { ...pull.head, ref: "next" } }] },
    });
    expect((await refresh(true)).pullRequest).toMatchObject({ number: 43, linkedBy: "branch" });
    expect(directory.seq).toBe(before + 4);
    run("remote", "remove", "origin");
    expect(await get()).toMatchObject({ repository: null, pullRequest: { number: 43 } });
  },
);

test.each([false, true])(
  "a burst shares one queued refresh, with force %s, and the interval starts at completion",
  async (force) => {
    const { gh, answers, clock, logs, refresh } = await setup();
    gh.answer(none, { ...answers, [open()]: { json: [pull], wait: "file" } });
    const first = refresh();
    await gh.waitFor(1);
    const rest = Array.from({ length: 10 }, (_, i) => refresh(force && i === 9));
    clock.advance(16000);
    expect(gh.api()).toHaveLength(1);
    gh.release();
    await Promise.all([first, ...rest]);
    expect(logs.filter((line) => line.startsWith("pullRequests.refresh"))).toHaveLength(2);
    const calls = force ? 6 : 3;
    expect(gh.api()).toHaveLength(calls);
    clock.advance(14999);
    await refresh();
    expect(gh.api()).toHaveLength(calls);
    clock.advance(1);
    await refresh();
    expect(gh.api()).toHaveLength(calls + 3);
    await refresh(true);
    expect(gh.api()).toHaveLength(calls + 6);
  },
);

test("an absent pull request leaves no link and a missing forge reports its error", async () => {
  const { gh, refresh, get, run } = await setup(false);
  run("switch", "main");
  await expect(refresh()).rejects.toMatchObject({ code: "forge_unavailable" });
  gh.install();
  gh.clock.advance(60000);
  gh.answer({ json: [] });
  expect((await refresh()).pullRequest).toBeNull();
  expect(gh.api()).toHaveLength(2);
  run("remote", "set-url", "origin", "git@other.example:acme/widget.git");
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release");
  expect(await get()).toMatchObject({ repository: null, suggestedBase: "release" });
  expect(await refresh(true)).toMatchObject({ repository: null, suggestedBase: "release" });
  expect(gh.api()).toHaveLength(2);
});

test("a rejected database transaction leaves the directory unchanged and escalates in a background refresh", async () => {
  const { gh, answers, directory, handlers, session, call, refresh, db, failed } = await setup();
  const before = directory.seq;
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  db.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON session_pull_requests BEGIN SELECT RAISE(ABORT,'link failed'); END;",
  );
  await expect(refresh()).rejects.toThrow("link failed");
  await handlers["git.push"]({ target: { session } }, call);
  await vi.waitFor(() => expect(String(failed[0])).toContain("link failed"), { timeout: 10000 });
  expect(directory.seq).toBe(before);
  expect(db.prepare("SELECT * FROM session_pull_requests").all()).toEqual([]);
});

test("the summary alone caps counts and deleting the session deletes its link", async () => {
  const { gh, answers, db, session, get, refresh } = await setup();
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  await refresh();
  const store = new SessionStore(db);
  const link = store.pullRequest(session)!;
  link.pullRequest.checks.counts.failed = 100001;
  link.pullRequest.checks.counts.pending = 100002;
  link.pullRequest.linkedBy = "new-kind";
  expect(store.link(session, link)).toMatchObject({ failed: 99999, pending: 99999 });
  expect((await get()).pullRequest).toMatchObject({
    linkedBy: "new-kind",
    checks: { counts: { failed: 100001, pending: 100002 } },
  });
  db.prepare("DELETE FROM sessions WHERE id=?").run(session);
  expect(store.pullRequest(session)).toBeUndefined();
});

test.each([
  "no_branch",
  "operation_in_progress",
  "nothing_to_commit",
  "no_remote",
  "not_on_forge",
  "forge_signed_out",
  "forge_unavailable",
  "same_branch",
  "invalid_params",
])("publish refuses %s before staging or changing either repository", async (code) => {
  const { run, remote, gh, answers, publish } = await setup(code !== "forge_unavailable");
  write(folder, "new");
  switch (code) {
    case "no_branch":
      run("switch", "--detach");
      break;
    case "operation_in_progress":
      write(folder, ".git/MERGE_HEAD", run("rev-parse", "HEAD") + "\n");
      break;
    case "no_remote":
      run("remote", "remove", "origin");
      break;
    case "not_on_forge":
      run("remote", "set-url", "origin", "git@gitlab.com:a/b.git");
      break;
    case "forge_signed_out":
      gh.answer(none, { ...answers, user: { code: 4 } });
      break;
    case "same_branch":
      run("switch", "main");
      break;
    case "invalid_params":
      run("switch", "-c", "a/".repeat(128) + "b");
      break;
  }
  const snapshot = () => [
    run("rev-parse", "HEAD"),
    run("ls-files", "--stage"),
    remote("for-each-ref"),
  ];
  const before = snapshot();
  await expect(
    publish({ commit: { ...commit, all: code !== "nothing_to_commit" } }),
  ).rejects.toMatchObject({
    code,
    ...(code === "same_branch"
      ? {
          message:
            "This branch is the base branch. Move the work to a branch of its own before you publish.",
        }
      : {}),
  });
  expect(snapshot()).toEqual(before);
  expect(gh.api().filter((call) => call.input)).toEqual([]);
});

test("a non-repository and an empty all commit fail before forge access", async () => {
  const { gh, publish } = await setup();
  await expect(publish({ commit })).rejects.toMatchObject({ code: "nothing_to_commit" });
  renameSync(join(folder, ".git"), join(root, "moved"));
  await expect(publish({ commit })).rejects.toMatchObject({ code: "not_a_repository" });
  expect(gh.calls()).toEqual([]);
});

test.each([true, false])(
  "an existing open pull request is reused unchanged, draft %s",
  async (draft) => {
    const { run, gh, answers, publish, wait, refresh } = await setup();
    const branch = "test/" + "x".repeat(250);
    run("switch", "-c", branch);
    const match = { ...pull, draft, head: { ...pull.head, ref: branch } };
    gh.answer(none, {
      ...answers,
      [open(branch)]: { json: [match] },
      [pulls + "/42"]: { json: match },
    });
    await refresh();
    write(folder, "new");
    run("add", "new");
    write(folder, "other");
    const published = await publish({ commit: { ...commit, all: false } });
    expect(published).toMatchObject({
      created: false,
      pushed: { branch: branch.slice(0, 200) },
      pullRequest: { linkedBy: "published", title: pull.title, head: branch },
    });
    expect(run("status", "--short")).toBe("?? other");
    await wait();
    expect(gh.api().filter((c) => c.input)).toEqual([]);
    expect(gh.api().filter((c) => c.args[1] === pulls + "/42")).toHaveLength(1);
  },
);

test("a pre-commit failure exposes no diagnostic and never pushes or opens", async () => {
  const { publish, logs, remote, gh } = await setup();
  write(folder, "new");
  logs.length = 0;
  writeFileSync(
    join(folder, ".git/hooks/pre-commit"),
    `#!/bin/sh
echo "${input.title} ${folder} ${pull.html_url} ${token}" >&2
exit 1
`,
    { mode: 0o755 },
  );
  await expect(publish({ commit })).rejects.toMatchObject({
    code: "hook_failed",
    message: "A Git hook stopped the action.",
  });
  expect(remote("for-each-ref")).toBe("");
  expect(gh.api().filter((c) => c.input)).toEqual([]);
  for (const secret of [input.title, folder, pull.html_url, token])
    expect(logs.join("").includes(secret)).toBe(false);
});

test("a rejected push reports the commit and still refreshes", async () => {
  const { publish, run, gh, bare, wait } = await setup();
  write(folder, "new");
  writeFileSync(join(bare, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await expect(publish({ commit })).rejects.toMatchObject({
    code: "rejected",
    message: expect.stringMatching(/^Committed [0-9a-f]{7}\. /),
  });
  await wait();
  expect(run("log", "-1", "--format=%B")).toBe(commit.message);
  expect(gh.api().filter((c) => c.input)).toEqual([]);
});

test("the slot covers the commit and push while the session stays busy until create ends", async () => {
  const { gh, answers, handlers, call, session, start, publish, wait } = await setup();
  const other = await start();
  write(folder, "new");
  for (const hook of ["pre-commit", "pre-push"])
    writeFileSync(
      join(folder, ".git/hooks", hook),
      `#!${process.execPath}
const fs=require("node:fs");
const file="${root}/${hook}";
const watcher=fs.watch("${root}",()=>{if(fs.existsSync(file+".done")) watcher.close()});
fs.writeFileSync(file,"");
`,
      { mode: 0o755 },
    );
  gh.answer(none, { ...answers, [pulls]: { json: pull, wait: "file" } });
  const first = publish({ commit });
  try {
    for (const hook of ["pre-commit", "pre-push"]) {
      await vi.waitFor(() => expect(existsSync(join(root, hook))).toBe(true), { timeout: 10000 });
      await expect(
        handlers["git.commit"]({ target: { session }, message: "other" }, call),
      ).rejects.toMatchObject({ code: "git_busy" });
      await expect(publish({ session: other })).rejects.toMatchObject({ code: "git_busy" });
      write(root, hook + ".done");
    }
    await gh.waitFor(5);
    await expect(publish()).rejects.toMatchObject({ code: "git_busy" });
    await handlers["git.stage"]({ target: { session }, all: true }, call);
  } finally {
    for (const hook of ["pre-commit", "pre-push"]) write(root, hook + ".done");
    gh.release();
  }
  expect((await first).created).toBe(true);
  await wait();
});

test.each([false, true])(
  "a timed out create is recovered after a push, with commit %s",
  async (withCommit) => {
    const { gh, clock, answers, publish, wait, get, run } = await setup();
    write(folder, "new");
    gh.answer(none, { ...answers, [pulls]: { wait: "forever" } });
    const result = publish(withCommit ? { commit } : {});
    await gh.waitFor(5);
    gh.answer(none, { ...answers, [open()]: { json: [pull] } });
    clock.advance(30000);
    const prefix = withCommit
      ? "Committed " + run("rev-parse", "HEAD").slice(0, 7) + " and pushed it. "
      : "Pushed. ";
    await expect(result).rejects.toMatchObject({
      code: "timed_out",
      message: prefix + "GitHub did not answer within 30 seconds.",
    });
    await wait();
    expect((await get()).pullRequest).toMatchObject({ linkedBy: "branch", number: 42 });
  },
);

test("a closed match is replaced and each publish refreshes sign-in before changing Git", async () => {
  const { gh, answers, publish, wait } = await setup();
  gh.answer(none, { ...answers, [closed()]: { json: [{ ...pull, state: "closed" }] } });
  const result = await publish({ base: "release" });
  expect(result.created).toBe(true);
  expect(result.pullRequest).not.toHaveProperty("existing");
  expect(JSON.parse(gh.api().find((call) => call.input)!.input)).toEqual({
    ...input,
    head: "topic",
    base: "release",
  });
  await wait();
  gh.answer(none, { user: { code: 4 } });
  await expect(publish()).rejects.toMatchObject({ code: "forge_signed_out" });
});

test.each([true, false])(
  "a delayed branch lookup (match %s) returns the newer publication",
  async (match) => {
    const { gh, answers, refresh, publish, get, wait } = await setup();
    gh.answer(none, { [open()]: { json: match ? [{ ...pull, number: 1 }] : [], wait: "file" } });
    const pending = refresh();
    await gh.waitFor(1);
    gh.answer(none, answers);
    try {
      expect((await publish()).pullRequest.number).toBe(42);
    } finally {
      gh.release();
    }
    expect((await pending).pullRequest).toMatchObject({ number: 42, linkedBy: "published" });
    await wait();
    expect((await get()).pullRequest).toMatchObject({ number: 42, linkedBy: "published" });
  },
);

test("a push bypasses the interval and refresh failure keeps the stored link", async () => {
  const { gh, answers, refresh, get, session, call, handlers, logs, directory } = await setup();
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  const { pullRequest } = await refresh();
  const before = directory.seq;
  gh.answer({
    code: 1,
    stderr: "gh: " + input.title + " " + input.body + folder + " <token> " + pull.html_url,
  });
  await handlers["git.push"]({ target: { session } }, call);
  await vi.waitFor(
    () =>
      expect(logs.filter((line) => line.includes("(push) ended with forge_failed"))).toHaveLength(
        1,
      ),
    { timeout: 10000 },
  );
  await expect(refresh(true)).rejects.toMatchObject({
    code: "forge_failed",
    message: "The forge could not complete this action.",
  });
  expect((await get()).pullRequest).toEqual(pullRequest);
  expect(directory.seq).toBe(before);
});

test("publish sends the full branch and local default, even when push abbreviates its reply", async () => {
  const { gh, run, answers, publish, wait } = await setup();
  const branch = "other/" + "y".repeat(249);
  run("switch", "-c", branch);
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release");
  const created = { ...pull, head: { ...pull.head, ref: branch }, base: { ref: "release" } };
  gh.answer(none, {
    ...answers,
    [open(branch)]: { json: [] },
    [closed(branch)]: { json: [] },
    [pulls]: { json: created },
    [pulls + "/42"]: { json: created },
  });
  const result = await publish();
  expect(result.pushed.branch).toBe(branch.slice(0, 200));
  expect(JSON.parse(gh.api().find((c) => c.input)!.input)).toEqual({
    ...input,
    base: "release",
    head: branch,
  });
  expect(gh.api().some((c) => c.args[1] === "repos/acme/widget")).toBe(false);
  await wait();
});

test.each(["checkout", "push address"])(
  "a changed %s during sign-in stops publish before any write",
  async (change) => {
    const { gh, answers, run, remote, publish } = await setup();
    write(folder, "new");
    const snapshot = () => [
      run("for-each-ref"),
      run("ls-files", "--stage"),
      remote("for-each-ref"),
    ];
    const before = snapshot();
    gh.answer(none, { ...answers, user: { ...answers.user, wait: "file" } });
    const pending = publish({ commit });
    try {
      await gh.waitFor(1);
      if (change === "checkout") run("switch", "main");
      else run("remote", "set-url", "--push", "origin", "git@github.com:other/project.git");
    } finally {
      gh.release();
    }
    await expect(pending).rejects.toMatchObject({ code: "git_failed" });
    expect(snapshot()).toEqual(before);
    expect(gh.api().some((call) => call.input)).toBe(false);
  },
);

test("a post-commit checkout still reports the new commit on the pushed branch", async () => {
  const { run, remote, publish, wait } = await setup();
  write(folder, "new");
  writeFileSync(join(folder, ".git/hooks/post-commit"), "#!/bin/sh\ngit switch main\n", {
    mode: 0o755,
  });
  const result = await publish({ commit });
  await wait();
  expect(run("branch", "--show-current")).toBe("main");
  expect(result.commit).toBe(remote("rev-parse", "topic"));
  expect(result.commit).toBe(run("rev-parse", "topic"));
  expect(result.commit).not.toBe(run("rev-parse", "main"));
});

test("a post-commit change of push address stops the push and create", async () => {
  const { run, remote, gh, publish, wait } = await setup();
  write(folder, "new");
  writeFileSync(
    join(folder, ".git/hooks/post-commit"),
    "#!/bin/sh\ngit remote set-url --push origin git@github.com:other/project.git\n",
    { mode: 0o755 },
  );
  await expect(publish({ commit })).rejects.toMatchObject({
    code: "git_failed",
    message: expect.stringMatching(/^Committed [0-9a-f]{7}\. /),
  });
  await wait();
  expect(run("log", "-1", "--format=%B")).toBe(commit.message);
  expect(remote("for-each-ref")).toBe("");
  expect(gh.api().some((call) => call.input)).toBe(false);
});

test.each(["open", "merged"])(
  "a timed out create recovers on the published branch despite a previous %s link",
  async (state) => {
    const { run, gh, clock, refresh, get, publish, wait, answers } = await setup();
    if (state === "open") run("switch", "main");
    const previous =
      state === "open"
        ? { ...pull, head: { ...pull.head, ref: "main" } }
        : { ...pull, state: "closed", merged_at: "today" };
    gh.answer(none, {
      ...answers,
      [state === "open" ? open("main") : closed()]: { json: [previous] },
    });
    expect((await refresh()).pullRequest).toMatchObject({ number: 42, state });
    if (state === "open") run("switch", "topic");
    gh.answer(none, { ...answers, [pulls]: { wait: "forever" } });
    const pending = publish();
    await vi.waitFor(() => expect(gh.api().some((c) => c.input)).toBe(true), { timeout: 10000 });
    run("remote", "set-url", "origin", "git@github.com:other/project.git");
    gh.answer(none, { ...answers, [open()]: { json: [{ ...pull, number: 43 }] } });
    clock.advance(30000);
    await expect(pending).rejects.toMatchObject({ code: "timed_out" });
    await wait();
    expect((await get()).pullRequest).toMatchObject({ number: 43, linkedBy: "branch" });
    expect(gh.api().some((c) => c.args[1] === pulls + "/42")).toBe(false);
  },
);

test("a branch lookup cannot install a link after the checkout changes", async () => {
  const { run, gh, refresh, get } = await setup();
  gh.answer(none, { [open()]: { json: [pull], wait: "file" } });
  const pending = refresh();
  try {
    await gh.waitFor(1);
    run("switch", "main");
    gh.answer(none, { [open("main")]: { json: [] }, [closed("main")]: { json: [] } });
  } finally {
    gh.release();
  }
  expect((await pending).pullRequest).toBeNull();
  expect((await get()).pullRequest).toBeNull();
  expect((await refresh(true)).pullRequest).toBeNull();
});

function beforeGit(bin: string, command: string, script: string) {
  const git = join(bin, "git");
  const real = realpathSync(git);
  unlinkSync(git);
  writeFileSync(
    git,
    `#!/bin/sh
real="${real}"
case " $* " in
  *" ${command} "*) ${script} ;;
esac
exec "$real" "$@"
`,
    { mode: 0o755 },
  );
}

test.each(["destination", "tip"])(
  "if the %s changes as Git pushes, publish stops before creating a pull request",
  async (change) => {
    const { env, gh, publish, wait } = await setup();
    write(folder, "new");
    beforeGit(
      env.PATH,
      "push",
      change === "destination"
        ? '"$real" remote set-url --push origin git@github.com:other/project.git'
        : '"$real" update-ref refs/heads/topic refs/heads/main',
    );
    await expect(publish({ commit })).rejects.toMatchObject({
      code: "git_failed",
      message: expect.stringMatching(/^Committed [0-9a-f]{7} and pushed it\. /),
    });
    await wait();
    expect(gh.api().some((c) => c.input)).toBe(false);
  },
);

test.each([
  ["add", 60_000],
  ["commit", 300_000],
  ["push", 120_000],
] as const)("publish gives git %s its own %i ms deadline", async (command, limit) => {
  const { env, clock, publish, wait, logs, remote } = await setup();
  const started = join(root, "started");
  const release = join(root, "release");
  beforeGit(
    env.PATH,
    command,
    `"${process.execPath}" -e '
      const fs = require("node:fs");
      const watcher = fs.watch("${root}", () => {
        if (fs.existsSync("${release}")) watcher.close();
      });
      fs.writeFileSync("${started}", "");
    '`,
  );
  for (const late of [false, true]) {
    write(folder, "new", String(late));
    const pending = publish({ commit });
    try {
      await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 10000 });
      clock.advance(late ? limit : limit - 1);
    } finally {
      write(root, "release");
    }
    if (late) {
      await expect(pending).rejects.toMatchObject({ code: "timed_out" });
      if (command === "push") await wait();
    } else {
      expect((await pending).commit).toBe(remote("rev-parse", "topic"));
      await wait();
      logs.length = 0;
      renameSync(started, started + ".first");
      renameSync(release, release + ".first");
    }
  }
});

test.each([true, false])(
  "a queued recovery replaces the old link only for a new open match (%s)",
  async (found) => {
    const { gh, clock, answers, run, refresh, get, publish, wait } = await setup();
    gh.answer(none, { [open()]: { json: [pull] } });
    const original = (await refresh()).pullRequest;
    run("switch", "-c", "next");
    gh.answer(none, {
      ...answers,
      [open("next")]: { json: [] },
      [closed("next")]: { json: [] },
      [pulls]: { wait: "forever" },
      [pulls + "/42"]: { json: pull, wait: "file" },
    });
    const pending = publish();
    await vi.waitFor(() => expect(gh.api().some((c) => c.input)).toBe(true), { timeout: 10000 });
    clock.advance(1000);
    const running = refresh(true);
    await vi.waitFor(() => expect(gh.api().at(-1)?.args[1]).toBe(pulls + "/42"), {
      timeout: 10000,
    });
    const queued = refresh();
    const other = { ...pull, number: 43, head: { ...pull.head, ref: "next" } };
    gh.answer(none, {
      [open("next")]: { json: found ? [other] : [] },
      [closed("next")]: { json: [{ ...other, state: "closed" }] },
    });
    run("switch", "main");
    clock.advance(29000);
    try {
      await expect(pending).rejects.toMatchObject({ code: "timed_out" });
    } finally {
      gh.release();
    }
    expect((await running).pullRequest?.number).toBe(original?.number);
    const result = (await queued).pullRequest;
    await wait();
    expect(result?.number).toBe(found ? 43 : 42);
    expect((await get()).pullRequest).toEqual(result);
  },
);
