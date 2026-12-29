import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { ParsedParams } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { compareBranch } from "./pull-request-comparison.ts";
import { proposalInput } from "./pull-request-input.ts";
import { maxUntrackedFileBytes } from "./git.ts";
import { gitRunner } from "./git-run.ts";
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
  const added: (string | undefined)[] = [];
  adapter.pullRequestText = async (options) => {
    texts.push(options.text);
    added.push(options.added);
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
    added,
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
  expect(store.links.main(session)).toBeUndefined();
  expect(logs.join("\n")).not.toMatch(/private-|Proposed title|topic/);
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

test("a file that likely holds a secret is not read, new or committed on the branch", async () => {
  const { generate, run, texts } = await setup();
  write(folder, "a", "modified");
  write(folder, ".env", "private-new");
  expect(await generate({ base: "main", includeChanges: true })).toMatchObject({ generated: true });
  expect(texts[0]).toContain("+modified");
  expect(texts[0]).not.toMatch(/private-new|\.env/);
  run("add", ".env");
  run("commit", "-m", "Keep it");
  run("push", "origin", "main");
  await generate({ base: "main", includeChanges: false });
  expect(texts[1]).toContain(".env");
  expect(texts[1]).not.toContain("private-new");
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
  await expect(generate()).rejects.toMatchObject({
    code: "no_branch",
    message:
      "This session is on a commit without a branch. Create a branch here or switch to an existing branch, then try again.",
  });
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

test("Git older than 2.34 is unavailable", async () => {
  const { env, options, session, call } = await setup();
  const path = join(env.PATH, "git");
  unlinkSync(path);
  write(env.PATH, "git", "#!/bin/sh\necho 'git version 2.33.0'\n");
  chmodSync(path, 0o700);
  const restart = setupHandlers(options);
  await expect(
    restart["pullRequests.generate"]({ session, includeChanges: false }, call),
  ).rejects.toMatchObject({ code: "git_unavailable" });
});

test("default branch lookup keeps each forge refusal", async () => {
  const { generate, gh, logs } = await setup(false);
  const refusals = [
    ["forge_unavailable", {}],
    ["forge_signed_out", { code: 4 }],
    ["not_found", { code: 1, stderr: "gh: Not Found (HTTP 404)" }],
    ["forge_failed", { code: 1, stderr: "private-failure" }],
    ["too_large", { bytes: 4 * 1024 * 1024 + 1, json: {} }],
  ] as const;
  for (const [code, answer] of refusals) {
    gh.answer(none, { "repos/acme/widget": answer });
    await expect(generate()).rejects.toMatchObject({
      code,
      message: expect.not.stringContaining("private-failure"),
    });
    if (code === "forge_unavailable") {
      gh.install();
      gh.clock.advance(60000);
    }
  }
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
  const args = { base: "main", includeChanges: true, paths: ["a"] };
  const first = generate(args);
  const second = generate(args);
  for (const params of [
    { ...args, base: "other" },
    { ...args, includeChanges: false },
    { ...args, paths: ["b"] },
  ])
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
  expect(summaries).toHaveLength(6);
  expect(logs.join("\n")).not.toContain("private-exception");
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
  const { comparison } = await compareBranch(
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
  const { run, env, generate, texts } = await setup();
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  const subjects = Array.from({ length: 101 }, (_, i) => "Change " + (i + 1));
  const stream = subjects
    .slice(0, 100)
    .map(
      (subject, i) =>
        "commit refs/heads/topic\ncommitter Test <test@example.com> " +
        (1_700_000_000 + i) +
        " +0000\ndata " +
        subject.length +
        "\n" +
        subject +
        "\n" +
        (i === 0 ? "from " + run("rev-parse", "HEAD") + "\n" : ""),
    );
  execFileSync("git", ["fast-import", "--quiet"], { cwd: folder, env, input: stream.join("") });
  const listed = () => texts.at(-1)?.split("\nCommits\n")[1].split("\nFiles\n")[0];
  expect((await generate({ base: "main" })).cut).toBe(false);
  expect(listed()).toBe(subjects.slice(0, 100).reverse().join("\n\n"));
  run("commit", "--allow-empty", "-m", subjects[100]!);
  expect((await generate({ base: "main" })).cut).toBe(true);
  expect(listed()).toBe(subjects.slice(1).reverse().join("\n\n"));
});

test("a file replaced by a folder has only its own patch", async () => {
  const { run, generate, texts } = await setup();
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  unlinkSync(join(folder, "a"));
  write(folder, "a/last", "child-content\n");
  run("add", "-A");
  run("commit", "-m", "Replace file");
  expect((await generate({ base: "main" })).cut).toBe(false);
  const text = texts[0];
  expect(text).toContain("D a +0 -1");
  expect(text).toContain("-first");
  expect(text.match(/\+child-content/g) ?? []).toHaveLength(1);
});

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

test("selected files supply working copies without replacing staged edits", async () => {
  const { run, generate, texts } = await setup();
  write(folder, "a", "prepared");
  run("add", "a");
  write(folder, "a", "chosen version");
  write(folder, "other", "excluded version");
  await generate({ base: "main", includeChanges: true, paths: ["a"] });
  expect(texts[0]).toContain("chosen version");
  expect(texts[0]).not.toMatch(/prepared|excluded version/);
  expect(run("show", ":a")).toBe("prepared");
});

test("another branch cannot borrow a pending description", async () => {
  const { run, adapter, generate } = await setup();
  write(folder, "a", "topic change");
  let finish: (answer: string) => void;
  const started = new Promise<void>((ready) => {
    adapter.pullRequestText = () =>
      new Promise<string>((resolve) => {
        finish = resolve;
        ready();
      });
  });
  const params = { base: "main", includeChanges: true };
  const first = generate(params);
  await started;
  run("switch", "-c", "other");
  const second = generate(params);
  finish!("First description");
  await first;
  await expect(second).rejects.toMatchObject({ code: "generation_busy" });
});

const own = (gitTextRules: string) => ({ gitTextStyle: "custom" as const, gitTextRules });

test("own rules reach the model as an instruction and never as data, those of the folder first", async () => {
  const { generate, handlers, call, project, texts, added, logs, adapter } = await setup();
  write(folder, "a", "edited");
  await generate({ includeChanges: true });
  await handlers["settings.update"](own("Start every title with TEA:"), call);
  await generate({ includeChanges: true });
  await handlers["projects.setChoices"](
    { project, gitText: { style: "conventional", rules: "Start every title with CUP:" } },
    call,
  );
  await generate({ includeChanges: true });
  expect(added).toEqual([
    undefined,
    expect.stringContaining("Start every title with TEA:"),
    expect.stringMatching(/^(?!.*(?:TEA|CUP):).*`type: what it does`/s),
  ]);
  expect(new Set(texts).size).toBe(1);
  expect(texts[0]).not.toContain("TEA:");
  expect(logs.join("\n")).not.toMatch(/TEA:|CUP:/);
  await handlers["projects.setChoices"](
    { project, gitText: { style: "custom", rules: "End every title with a full stop" } },
    call,
  );
  adapter.pullRequestText = async () => '{"title":"Edit it.","description":"Closes TEA-1"}';
  expect(await generate({ includeChanges: true })).toMatchObject({
    title: "Edit it.",
    body: "Closes TEA-1",
    generated: true,
  });
});

test("rules with a known secret ask no model, and rules changed while it writes are not mixed in", async () => {
  const { generate, handlers, call, project, texts, adapter } = await setup();
  write(folder, "a", "edited");
  await handlers["projects.setSecret"](
    { project, name: "SHOP_TOKEN", value: "made-up-token" },
    call,
  );
  await handlers["settings.update"](own("Name made-up-token"), call);
  expect(await generate({ includeChanges: true })).toMatchObject({ generated: false });
  expect(texts).toEqual([]);
  await handlers["settings.update"](own("Start with TEA:"), call);
  let answer!: (text: string) => void;
  const text = new Promise<string>((resolve) => (answer = resolve));
  const asked = new Promise<void>((resolve) => {
    adapter.pullRequestText = () => {
      resolve();
      return text;
    };
  });
  const first = generate({ includeChanges: true });
  await asked;
  await handlers["settings.update"](own("Start with CUP:"), call);
  await expect(generate({ includeChanges: true })).rejects.toMatchObject({
    code: "generation_busy",
  });
  answer("TEA: Edit it");
  expect(await first).toMatchObject({ title: "TEA: Edit it" });
});

const form = "## What it does\n\n<!-- Say it briefly. -->\n\n- [ ] Has a test\n";
const templates = (texts: string[]) =>
  texts.map((text) => /\nTemplate\n([\s\S]*)\nPatch\n/.exec(text)?.[1]);

/** Commits files to `main`, the base, and starts `topic` again from there with one change. */
function base(run: Awaited<ReturnType<typeof setup>>["run"], files: Record<string, string>) {
  run("switch", "main");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    write(folder, path, text);
    run("add", "-f", path);
  }
  return finish(run);
}

function finish(run: Awaited<ReturnType<typeof setup>>["run"]) {
  run("commit", "-m", "Add forms");
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  run("switch", "-C", "topic");
  write(folder, "a", "edited");
  run("commit", "-am", "Edit it");
}

test("the template is found in its three places in order, in any case of letters", async () => {
  const { run, generate, texts, added } = await setup();
  write(folder, "a", "edited");
  await generate({ includeChanges: true });
  run("checkout", "a");
  base(run, { "docs/Pull_Request_Template.txt": "Of docs" });
  await generate();
  base(run, { PULL_REQUEST_TEMPLATE: "Of the root", "pull_request_template.rst": "Not one" });
  await generate();
  base(run, {
    ".github/PULL_REQUEST_TEMPLATE/one.md": "One of several",
    ".github/pull_request_template.txt": "Second",
  });
  await generate();
  base(run, { ".github/PULL_REQUEST_TEMPLATE.md": form });
  await generate();
  expect(templates(texts)).toEqual([undefined, "Of docs", "Of the root", "Second", form]);
  expect(added.map((text) => text?.includes("part named Template"))).toEqual([
    undefined,
    true,
    true,
    true,
    true,
  ]);
});

test("the template is the one of the base, never an uncommitted, linked or later one", async () => {
  const { run, generate, texts } = await setup();
  base(run, { ".github/pull_request_template.md": form });
  write(folder, ".github/pull_request_template.md", "Uncommitted");
  await generate({ includeChanges: true });
  run("commit", "-am", "Change the form");
  await generate();
  run("switch", "main");
  run("rm", ".github/pull_request_template.md");
  write(folder, "outside.md", "Behind a link");
  mkdirSync(join(folder, ".github"), { recursive: true });
  symlinkSync("../outside.md", join(folder, ".github/pull_request_template.md"));
  run("add", ".github", "outside.md");
  finish(run);
  await generate();
  expect(templates(texts)).toEqual([form, form, undefined]);
});

test("a template that is too long, blank or not text is left out, and so is one with the switch off", async () => {
  const { run, generate, texts, added, handlers, call } = await setup();
  const path = ".github/pull_request_template.md";
  base(run, { [path]: "é".repeat(8000) });
  await generate();
  for (const text of ["é".repeat(8001), "a".repeat(40_000), " \n\n"]) {
    base(run, { [path]: text });
    expect(await generate()).toMatchObject({ generated: true });
  }
  run("switch", "main");
  writeFileSync(join(folder, path), Buffer.from([0xff, 0xfe, 0x41]));
  run("add", path);
  finish(run);
  expect(await generate()).toMatchObject({ generated: true });
  base(run, { [path]: form });
  await handlers["settings.update"]({ pullRequestTemplate: false }, call);
  await generate();
  expect(templates(texts)).toEqual(["é".repeat(8000), ...Array(5).fill(undefined)]);
  expect(added.slice(1)).toEqual(Array(5).fill(undefined));
});

test("a template that Git cannot read never makes the suggestion fail", async () => {
  const { run, generate, texts, env } = await setup();
  base(run, { ".github/pull_request_template.md": form });
  unlinkSync(join(env.PATH, "git"));
  writeGitWrapper(
    env.PATH,
    { ...env, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    'case " $* " in *" ls-tree "*) exit 128 ;; esac',
  );
  expect(await generate()).toMatchObject({ generated: true, title: "Proposed title" });
  expect(templates(texts)).toEqual([undefined]);
});

test("a template is scrubbed, and the input keeps its limit with it", async () => {
  const file = (path: string) => ({
    path,
    change: "M",
    read: async () => ({ counts: { added: 1, removed: 1 }, patch: "p".repeat(5000) }),
  });
  const files = Array.from({ length: 20 }, (_, i) => file("file-" + i));
  const comparison = { commits: [], files, total: 20, more: false, cut: false };
  const scrub = (text: string) => text.replaceAll("made-up-token", "[secret]");
  const template = "## made-up-token\n" + "t".repeat(7900);
  const input = await proposalInput("", "topic", "main", comparison, scrub, template);
  expect(Array.from(input.text).length).toBeLessThanOrEqual(60_000);
  expect(input.text).toContain("\nTemplate\n## [secret]\n" + "t".repeat(7900) + "\nPatch\n");
  expect(input.cut).toBe(true);
});
