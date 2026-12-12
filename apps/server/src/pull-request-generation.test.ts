import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { maxItemBytes, type ParsedParams } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { compareBranch } from "./pull-request-comparison.ts";
import { proposalInput } from "./pull-request-input.ts";
import { maxUntrackedFileBytes } from "./git.ts";
import { gitRunner } from "./git-run.ts";
import { GitHub } from "./forge-github.ts";
import { MethodError } from "./method-error.ts";
import { write, writeGitWrapper } from "./git-test-support.ts";
import type { Call } from "./methods.ts";
import { prepare, none } from "./pull-request-test-support.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, root, useSessionServers } from "./test-session-server.ts";
import type { Sessions } from "./sessions.ts";
import type { ToolCallsOptions } from "./tools/calls.ts";
import { tick } from "./tools/test-secrets.ts";
import { testAdapter } from "./test-sessions.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

async function setup(installed = true, privateDir = dataDir) {
  const scene = prepare(installed);
  mkdirSync(privateDir, { recursive: true });
  const db = memoryDatabase();
  const logs: string[] = [];
  const { adapter } = testAdapter();
  const texts: string[] = [];
  adapter.pullRequestText = async ({ text }) => {
    texts.push(text);
    return "Proposed title\nBody";
  };
  const clock = scene.gh.clock;
  const environment = vi.fn(async () => scene.env);
  const options = {
    db,
    dataDir: privateDir,
    home,
    adapters: [adapter],
    sessionClock: clock,
    environment,
    log: (line: string) => logs.push(line),
  };
  let tools!: Omit<ToolCallsOptions, "log">;
  const handlers = setupHandlers({
    ...options,
    onTools: (value) => {
      tools = value;
    },
  });
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: folder }, call)).project.id;
  const session = (await handlers["sessions.start"]({ agent: "test", project }, call)).session.id;
  const generate = (params: Partial<ParsedParams<"pullRequests.generate">> = {}) =>
    handlers["pullRequests.generate"]({ session, includeChanges: false, ...params }, call);
  return {
    ...scene,
    sessions: tools.sessions() as Sessions,
    generate,
    handlers,
    call,
    project,
    session,
    logs,
    db,
    adapter,
    clock,
    texts,
    environment,
    options,
  };
}

test("the comparison uses the merge base, first user text alone and newest commits first", async () => {
  const { run, gh, session, db, generate, texts, logs, env } = await setup();
  write(folder, "a", "base only");
  run("commit", "-am", "Other change");
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  run("reset", "--hard", "main");
  for (const name of ["one", "two", "three"]) {
    write(folder, name, "private-diff " + name);
    run("add", name);
    run("commit", "-m", "Change " + name, "-m", "private-commit " + name);
  }
  write(folder, "a", "working");
  const store = new SessionStore(db);
  for (const [seq, kind, text] of [
    [3, "user", "later"],
    [1, "agent", "ignored"],
    [2, "user", "private-request"],
  ] as const) {
    store.insertItem(session, {
      id: String(seq),
      seq,
      rev: seq,
      open: false,
      body: JSON.stringify({ kind, text, attachments: ["private-attachment"] }),
    });
  }
  const before = run("for-each-ref");
  unlinkSync(join(env.PATH, "git"));
  const trace = join(root, "commands");
  writeGitWrapper(
    env.PATH,
    { ...env, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    'printf "%s\\n" "$@" >> "' + trace + '"',
  );
  const result = await generate({ base: "main" });
  expect(result).toEqual({
    base: "main",
    generated: true,
    cut: false,
    title: "Proposed title",
    body: "Body",
  });
  expect(texts[0]).toContain(
    "Request\nprivate-request\nBranch\ntopic\nBase main\nCommits\nChange three\nprivate-commit three\n\nChange two\nprivate-commit two\n\nChange one\nprivate-commit one",
  );
  expect(texts[0]).toContain("A one +1 -0\nA three +1 -0\nA two +1 -0");
  expect(texts[0]).toMatch(
    /\+private-diff one[\s\S]*\+private-diff three[\s\S]*\+private-diff two/,
  );
  expect(texts[0]).not.toMatch(/working|base only|Other change|later|ignored|private-attachment/);
  const args = readFileSync(trace, "utf8").split("\n");
  expect(args).toContain("log");
  expect(args).not.toContain("fetch");
  expect(run("for-each-ref")).toBe(before);
  expect(gh.calls()).toEqual([]);
  expect(store.pullRequest(session)).toBeUndefined();
  expect(logs.join("\n")).not.toMatch(/private-|Proposed title|topic/);
});

test("the first user item is bounded in bytes before it is read", async () => {
  const { db, session } = await setup();
  const store = new SessionStore(db);
  const item = JSON.stringify({ kind: "user", text: "first" });
  const insert = (size: number) =>
    store.insertItem(session, { id: "id", seq: 1, rev: 1, open: false, body: item.padEnd(size) });
  expect(store.firstRequest(session)).toBe("");
  insert(maxItemBytes);
  expect(store.firstRequest(session)).toBe("first");
  db.prepare("DELETE FROM timeline_items").run();
  insert(maxItemBytes + 1);
  expect(store.firstRequest(session)).toBe("");
});

test("the staged comparison excludes further edits and leaves the index and working tree untouched", async () => {
  const { run, generate, texts } = await setup();
  write(folder, "a", "staged\n");
  run("add", "a");
  write(folder, "a", "later\n");
  write(folder, "new", "untracked");
  const index = () => readFileSync(join(folder, ".git/index"));
  const before = index();
  expect(await generate({ base: "unknown", includeChanges: true })).toMatchObject({
    generated: true,
    cut: false,
  });
  expect(texts[0]).toContain("M a +1 -1");
  expect(texts[0]).toContain("+staged");
  expect(texts[0]).not.toMatch(/later|untracked/);
  expect(index().equals(before)).toBe(true);
  expect(readFileSync(join(folder, "a"), "utf8")).toBe("later\n");
});

test("working files include only publishable content and mark omitted patches", async () => {
  const privateDir = join(folder, "private");
  const { generate, texts, run } = await setup(true, privateDir);
  write(folder, ".git/info/exclude", "ignored\n");
  write(folder, "ignored", "ignored-secret");
  write(folder, "a", "modified\n");
  write(folder, "b", Buffer.from([0xff]));
  write(folder, "new", "untracked\n");
  write(folder, "binary", Buffer.from([0, 1]));
  write(folder, "bad", Buffer.from([255]));
  write(folder, "big");
  truncateSync(join(folder, "big"), maxUntrackedFileBytes + 1);
  write(privateDir, "hidden", "secret");
  symlinkSync("private/hidden", join(folder, "link"));
  const before = run("ls-files", "--stage");
  expect(await generate({ base: "main", includeChanges: true })).toMatchObject({
    generated: true,
    cut: true,
  });
  const text = texts[0];
  for (const part of [
    "+modified",
    "M b +1 -1 (not UTF-8)",
    "A new +1 -0",
    "+untracked",
    "A binary ? ? (binary)",
    "A bad +1 -0 (not UTF-8)",
    "A big ? ? (too large)",
    "A link +1 -0",
    "+private/hidden",
  ])
    expect(text).toContain(part);
  expect(text).not.toMatch(/secret|A private|ignored/);
  expect(run("ls-files", "--stage")).toBe(before);
});

test("an unborn branch compares untracked or staged files to an empty tree", async () => {
  const { generate, texts, run } = await setup();
  run("switch", "--orphan", "fresh");
  write(folder, "new", "first");
  expect(await generate({ base: "main" })).toMatchObject({
    title: "fresh",
    generated: false,
    body: "",
  });
  await generate({ base: "main", includeChanges: true });
  run("add", "new");
  write(folder, "new", "second");
  await generate({ base: "main", includeChanges: true });
  expect(texts).toHaveLength(2);
  for (const text of texts) {
    expect(text).toContain("Commits\n\nFiles\nA new +1 -0");
    expect(text).toContain("+first");
    expect(text).not.toContain("second");
  }
});

test("missing local refs give a plain session title, using the forge only as the last base source", async () => {
  const { generate, run, gh, bare, handlers, session, call, texts } = await setup();
  await handlers["sessions.rename"]({ session, title: "My session" }, call);
  expect(await generate({ base: "chosen" })).toEqual({
    title: "My session",
    base: "chosen",
    cut: false,
    generated: false,
    body: "",
  });
  expect(gh.calls()).toEqual([]);
  expect((await generate()).base).toBe("main");
  expect(gh.api().map((row) => row.args[1])).toEqual(["repos/acme/widget"]);
  run("remote", "set-url", "origin", bare);
  await expect(generate()).rejects.toMatchObject({ code: "not_on_forge" });
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/dev");
  expect((await generate()).base).toBe("dev");
  expect((await generate({ base: "explicit" })).base).toBe("explicit");
  expect(texts).toEqual([]);
  expect(gh.api()).toHaveLength(1);
});

test("a worktree uses its own remote base and preserves worktree refusals", async () => {
  const { run, gh, project, handlers, call, db, generate } = await setup();
  run("push", "origin", "topic:release");
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const {
    session: { id: session },
  } = await handlers["sessions.start"](
    {
      agent: "test",
      project,
      worktree: {
        branch: "work",
        base: { kind: "remote", remote: "origin", branch: "release", fetch: false },
      },
    },
    call,
  );
  expect((await generate({ session })).base).toBe("release");
  expect(gh.calls()).toEqual([]);
  for (const state of ["missing", "removed"]) {
    db.prepare("UPDATE worktrees SET state=? WHERE session_id=?").run(state, session);
    await expect(generate({ session })).rejects.toMatchObject({
      code: "worktree_" + state,
      message: expect.not.stringContaining(root),
    });
  }
});

test("unknown and title-only agents are refused before gathering", async () => {
  const { environment, adapter, generate, db, session, options, gh, call } = await setup();
  delete adapter.pullRequestText;
  adapter.title = async () => "unused";
  environment.mockClear();
  await expect(generate()).rejects.toMatchObject({ code: "unsupported" });
  db.prepare("UPDATE sessions SET agent='unknown' WHERE id=?").run(session);
  const restart = setupHandlers(options);
  await expect(
    restart["pullRequests.generate"]({ session, includeChanges: true }, call),
  ).rejects.toMatchObject({ code: "unsupported" });
  await expect(generate({ session: "missing" })).rejects.toMatchObject({ code: "not_found" });
  expect(environment).not.toHaveBeenCalled();
  expect(gh.calls()).toEqual([]);
});

test("the repository, branch, push remote and Git version are required", async () => {
  const { generate, run, gh, env } = await setup();
  run("switch", "--detach");
  await expect(generate()).rejects.toMatchObject({ code: "no_branch" });
  run("switch", "topic");
  run("remote", "remove", "origin");
  await expect(generate()).rejects.toMatchObject({ code: "no_remote" });
  renameSync(join(folder, ".git"), join(root, "gone"));
  await expect(generate()).rejects.toMatchObject({ code: "not_a_repository" });
  chmodSync(folder, 0);
  try {
    await expect(generate()).rejects.toMatchObject({ code: "permission_denied" });
  } finally {
    chmodSync(folder, 0o700);
  }
  unlinkSync(join(env.PATH, "git"));
  await expect(generate()).rejects.toMatchObject({ code: "git_unavailable" });
  expect(gh.calls()).toEqual([]);
});

test.each([
  ["forge_unavailable", {}],
  ["forge_signed_out", { code: 4 }],
  ["not_found", { code: 1, stderr: "gh: Not Found (HTTP 404)" }],
  ["forge_failed", { code: 1, stderr: "private-failure" }],
  ["too_large", { bytes: 4 * 1024 * 1024 + 1, json: {} }],
] as const)("default branch lookup keeps %s", async (code, answer) => {
  const { generate, gh, logs } = await setup(code !== "forge_unavailable");
  gh.answer(none, { "repos/acme/widget": answer });
  await expect(generate()).rejects.toMatchObject({
    code,
    message: expect.not.stringContaining("private-failure"),
  });
  expect(logs.join("\n")).not.toContain("private-failure");
});

test("gathering shares its original 30 seconds with the forge", async () => {
  const { generate, gh, clock } = await setup();
  gh.answer(none, { "repos/acme/widget": { wait: "forever" } });
  const pending = generate();
  clock.advance(20_000);
  await gh.waitFor(1);
  clock.advance(9999);
  const refusal = expect(pending).rejects.toMatchObject({ code: "timed_out" });
  clock.advance(1);
  await refusal;
});

test("identical requests share work, different requests are busy and failure allows another call", async () => {
  const { adapter, generate, logs, run } = await setup();
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  run("commit", "--allow-empty", "-m", "Latest");
  const write = vi.fn(async () => {
    throw new Error("private-exception");
  });
  adapter.pullRequestText = write;
  const args = { base: "main" };
  const first = generate(args);
  const second = generate(args);
  for (const params of [{ base: "other" }, { ...args, includeChanges: true }])
    await expect(generate(params)).rejects.toMatchObject({
      code: "generation_busy",
      message: "A title and description are already being written for this session.",
    });
  expect(await first).toEqual({
    title: "Latest",
    body: "- Latest",
    generated: false,
    base: "main",
    cut: false,
  });
  expect(await second).toEqual(await first);
  expect(write).toHaveBeenCalledTimes(1);
  adapter.pullRequestText = async () => "Next";
  expect((await generate(args)).generated).toBe(true);
  const summaries = logs.filter((line) => line.startsWith("pullRequests.generate"));
  expect(summaries).toHaveLength(5);
  expect(logs.join("\n")).not.toContain("private-exception");
});

test("comparison commands bound stdout while looking up refs with the smaller limit", async () => {
  const head = "a".repeat(40);
  const base = "b".repeat(40);
  const limit = 2 * 1024 * 1024;
  const comparison = await compareBranch(
    {
      folder,
      repository: { root: folder, gitDir: join(folder, ".git") },
      folders: [folder],
      async run({ args, maxStdout, overflow, localOnly }) {
        const ref = args.includes("rev-parse");
        expect(maxStdout).toBe(ref ? 1024 * 1024 : limit);
        expect(overflow).toBe(ref ? "fail" : "cut");
        if (!ref) expect(localOnly).toBe(true);
        const answer = (text: string, cut = false) => ({
          code: cut ? null : 0,
          cut,
          stdout: Buffer.from(text),
          stderr: "",
        });
        if (ref) return answer((args.includes("HEAD") ? head : base) + "\n");
        if (args.includes("log")) return answer("Subject\0" + "x".repeat(50_000) + "\n\0");
        if (args.includes("merge-base")) return answer(base + "\n");
        expect(args).toEqual(
          expect.arrayContaining(["diff.autoRefreshIndex=false", "--no-ext-diff", "--no-textconv"]),
        );
        if (args.includes("--raw")) return answer(":100644 100644 abc def M\0a\0" + "1\t0\ta\0");
        return answer("a".repeat(limit), true);
      },
    },
    "origin",
    "main",
    false,
  );
  const result = await proposalInput("", "topic", "main", comparison);
  expect(comparison.cut).toBe(true);
  expect(result.cut).toBe(true);
  expect(result.text).toContain("Subject\n" + "x".repeat(1000) + "\nFiles\nM a +1 -0");
  expect(result.text.split("\nPatch\n")[1]).toBe("a".repeat(4000));
});

test("a running proposal expires two minutes after arrival, including time spent gathering", async () => {
  const { run, adapter, generate, clock } = await setup();
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  run("commit", "--allow-empty", "-m", "Newest");
  let started: (signal: AbortSignal) => void;
  const running = new Promise<AbortSignal>((resolve) => {
    started = resolve;
  });
  adapter.pullRequestText = ({ signal }) =>
    new Promise((resolve) => {
      started(signal);
      signal.addEventListener("abort", () => resolve("ignored"), { once: true });
    });
  const call = generate({ base: "main" });
  clock.advance(29_999);
  const signal = await running;
  clock.advance(90_000);
  expect(signal.aborted).toBe(false);
  clock.advance(1);
  expect(signal.aborted).toBe(true);
  expect(await call).toMatchObject({ generated: false, title: "Newest", body: "- Newest" });
});

test("a busy forge rejects the lookup before any agent call", async ({ onTestFinished }) => {
  const { generate, texts } = await setup();
  const busy = vi
    .spyOn(GitHub.prototype, "defaultBranch")
    .mockRejectedValue(new MethodError("forge_busy", "The forge is busy."));
  onTestFinished(() => {
    busy.mockRestore();
  });
  await expect(generate()).rejects.toMatchObject({ code: "forge_busy" });
  expect(texts).toHaveLength(0);
});

test("Git older than 2.34 is unavailable", async () => {
  const { env, generate } = await setup();
  const path = join(env.PATH, "git");
  unlinkSync(path);
  write(env.PATH, "git", "#!/bin/sh\necho 'git version 2.33.0'\n");
  chmodSync(path, 0o700);
  await expect(generate()).rejects.toMatchObject({ code: "git_unavailable" });
});

test("the comparison excludes private tracked data and never follows a replaced folder", async () => {
  const privateDir = join(folder, "private");
  const { run, generate, texts, env, clock } = await setup(true, privateDir);
  write(privateDir, "hidden", "secret");
  write(folder, "a", "included");
  run("add", "private", "a");
  await generate({ base: "main", includeChanges: true });
  expect(texts[0]).toContain("+included");
  expect(texts[0]).not.toMatch(/secret|private/);
  run("reset", "--hard");
  write(folder, "sub/hidden", "original");
  write(privateDir, "hidden", "secret");
  const runGit = gitRunner({ environment: async () => env, clock });
  const comparison = await compareBranch(
    {
      folder,
      folders: [folder],
      repository: { root: folder, gitDir: join(folder, ".git") },
      run: (command) => runGit({ ...command, startedAt: clock.now(), timeLimitMs: 30000 }),
    },
    "origin",
    "main",
    true,
    "private",
  );
  renameSync(join(folder, "sub"), join(folder, "moved"));
  symlinkSync(privateDir, join(folder, "sub"));
  const input = await proposalInput("", "topic", "main", comparison);
  expect(input.text).toContain("sub/hidden ? ? (unavailable)");
  expect(input.text).not.toContain("secret");
  expect(input.cut).toBe(true);
});

test("the session scrubs supplied values from the comparison and both bounded proposals", async () => {
  const { sessions, session, run, generate, texts, adapter, logs, handlers, project, call } =
    await setup();
  const value = "zQ7";
  await handlers["projects.setTrust"]({ project, trust: "trusted" }, call);
  sessions.rename({ session, title: "Work on " + value });
  sessions.send({ session, text: "Update files" });
  await tick();
  const supplied = sessions.askForSecret(
    session,
    { label: "Publish", reason: null },
    new AbortController().signal,
  );
  const request = sessions.read({ sessions: [session] }).sessions[0]!.data.request!.id;
  sessions.answer({ session, request, answer: { kind: "secret", value } });
  await supplied;
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  write(folder, "a", value.repeat(1000));
  write(root, "message", "Use " + value + "\n\n" + value);
  run("commit", "-aF", join(root, "message"));
  const answer = JSON.stringify({ title: value.repeat(20), description: value.repeat(1500) });
  adapter.pullRequestText = async ({ text }) => {
    texts.push(text);
    return answer;
  };
  const generated = await generate({ base: "main" });
  adapter.pullRequestText = async () => "";
  const plain = await generate({ base: "main" });
  const empty = await generate({ base: "unknown" });
  expect(empty.title === "Work on [secret]").toBe(true);
  for (const part of [texts[0], generated.title, generated.body, plain.title, plain.body, ...logs])
    expect(part.includes(value)).toBe(false);
  expect(texts[0].includes("Use [secret]\n[secret]")).toBe(true);
  expect(texts[0].includes("+[secret]")).toBe(true);
  expect(texts[0].split("\nPatch\n")[1]).toHaveLength(4000);
  expect(generated.cut).toBe(true);
  expect(generated.generated).toBe(true);
  expect(generated.title).toHaveLength(100);
  expect(generated.body).toHaveLength(8000);
  expect(plain).toMatchObject({ generated: false, title: "Use [secret]", body: "- Use [secret]" });
});

test("Git supplies 100 commits and the next commit marks the comparison as cut", async () => {
  const { run, generate, texts } = await setup();
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  const subjects: string[] = [];
  for (let index = 1; index <= 101; index++) {
    const subject = "Change " + index;
    run("commit", "--allow-empty", "-m", subject);
    subjects.unshift(subject);
    if (index < 100) continue;
    expect((await generate({ base: "main" })).cut).toBe(index === 101);
    expect(texts.at(-1)?.split("\nCommits\n")[1].split("\nFiles\n")[0]).toBe(
      subjects.slice(0, 100).join("\n\n"),
    );
  }
});

test.each([2, 301])(
  "a file replaced by a folder has only its own patch among %i paths",
  async (count) => {
    const { run, generate, texts } = await setup();
    run("update-ref", "refs/remotes/origin/main", "HEAD");
    unlinkSync(join(folder, "a"));
    for (let i = 2; i < count; i++) write(folder, "a-" + i, "");
    write(folder, "a/last", "child-content\n");
    run("add", "-A");
    run("commit", "-m", "Replace file");
    expect((await generate({ base: "main" })).cut).toBe(count === 301);
    const text = texts[0];
    expect(text).toContain("D a +0 -1");
    expect(text).toContain("-first");
    expect(text.match(/\+child-content/g) ?? []).toHaveLength(count === 301 ? 0 : 1);
    if (count === 301) {
      expect(text).toContain("1 more file");
      expect(text).not.toContain("a/last");
    }
  },
);

test("untracked names are literal files even when Git recognises them as arguments", async () => {
  const { generate, texts } = await setup();
  const names = ["-", "--stat", ":", ":(glob)*"];
  for (const path of names) write(folder, path, "added " + path + "\n");
  await generate({ base: "main", includeChanges: true });
  for (const path of names) {
    expect(texts[0]).toContain("A " + path + " +1 -0");
    expect(texts[0]).toContain("+added " + path + "\n");
  }
});
