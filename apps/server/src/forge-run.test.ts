import { existsSync, readFileSync } from "node:fs";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { fixed, removed, repository, standIn, token } from "./forge-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
let gh: ReturnType<typeof standIn>;
beforeEach(() => {
  gh = standIn(root, false);
});
afterEach(() => {
  gh.controller.abort();
  expect(gh.logs.join("\n").includes(token)).toBe(false);
});

const branch = (request = gh.request()) => gh.forge.defaultBranch(repository, request);
const account = (refresh = false) => gh.forge.account(gh.request(), refresh);
const success = { json: { login: "octocat", default_branch: "main" } };
const timeout = { code: "timed_out", message: "GitHub did not answer within 30 seconds." };

test.each([
  { version: false, stuck: false },
  { version: false, stuck: true },
  { version: true, stuck: false },
  { version: true, stuck: true },
])(
  "a process started by gh is gone after exit or timeout (version $version, stuck $stuck)",
  async ({ version, stuck }) => {
    gh.install();
    const behaviour = { child: true, wait: stuck ? ("forever" as const) : undefined };
    if (version) gh.answer(success, {}, { stdout: "gh version 2.45.0", ...behaviour });
    else gh.answer({ ...success, ...behaviour });
    const result = branch();
    const file = gh.env.GH_CONFIG_DIR + "/child";
    const pid = await vi.waitFor(
      () => {
        const value = Number(readFileSync(file, "utf8"));
        expect(value).toBeGreaterThan(1);
        return value;
      },
      { timeout: 10_000 },
    );
    try {
      if (stuck) {
        expect(existsSync(`/proc/${pid}`)).toBe(true);
        gh.clock.advance(30_000);
        await expect(result).rejects.toMatchObject(timeout);
      } else expect(await result).toBe("main");
      await vi.waitFor(() => expect(existsSync(`/proc/${pid}`)).toBe(false));
    } finally {
      if (existsSync(`/proc/${pid}`)) process.kill(pid, "SIGKILL");
    }
  },
);

test("a version reading still needed by a later request survives the first deadline", async () => {
  gh.install();
  gh.answer(success, {}, { stdout: "gh version 2.45.0", wait: "file" });
  const request = gh.request();
  const earlier = branch({ ...request, startedAt: request.startedAt - 29_000 });
  const later = branch();
  await vi.waitFor(() => expect(gh.calls()).toHaveLength(1), { timeout: 10_000 });
  gh.clock.advance(1000);
  await expect(earlier).rejects.toMatchObject(timeout);
  gh.release();
  expect(await later).toBe("main");
  expect(gh.calls().map((call) => call.args[0])).toEqual(["--version", "api"]);
});

test("a missing program, then 2.44, 2.45 and a newer version, each kept for a minute", async () => {
  expect(await account()).toMatchObject({ state: "unavailable" });
  gh.install();
  gh.answer(success, {}, { stdout: "gh version 2.44.0" });
  gh.clock.advance(59_999);
  await expect(branch()).rejects.toMatchObject({
    code: "forge_unavailable",
    message: expect.stringContaining("not installed"),
  });
  gh.clock.advance(1);
  expect(await account()).toEqual({
    state: "unavailable",
    message:
      "gh 2.44.0 is older than 2.45.0, the oldest Whaleshark works with. Update gh on this machine.",
  });
  expect(gh.logs).toEqual(["gh version ended with forge_unavailable after 0 ms"]);
  gh.answer(success);
  await expect(branch()).rejects.toMatchObject({ code: "forge_unavailable" });
  gh.clock.advance(60_000);
  expect(await branch()).toBe("main");
  gh.answer(success, {}, { stdout: "gh version 3.1.5" });
  gh.clock.advance(59_999);
  expect(await branch()).toBe("main");
  expect(gh.calls().filter((call) => call.args[0] === "--version")).toHaveLength(2);
  gh.clock.advance(1);
  expect(await branch()).toBe("main");
  expect(gh.calls().map((call) => call.args[0])).toEqual([
    "--version",
    "--version",
    "api",
    "api",
    "--version",
    "api",
  ]);
});

test("version and user run on the isolated agent PATH with no prompt, pager, or debug output", async () => {
  gh.install();
  gh.answer(success);
  expect(await account()).toEqual({ state: "signed-in", login: "octocat" });
  const calls = gh.calls();
  expect(calls.map(({ args, input }) => ({ args, input }))).toEqual([
    { args: ["--version"], input: "" },
    { args: ["api", "user", "--hostname", "github.com"], input: "" },
  ]);
  for (const call of calls) {
    expect(call.fixed).toEqual(fixed);
    for (const key of removed) expect(call.names).not.toContain(key);
    for (const key of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "GH_CONFIG_DIR",
      "XDG_CONFIG_HOME",
      "HOME",
      "DBUS_SESSION_BUS_ADDRESS",
    ])
      expect(call.names).toContain(key);
  }
  expect(gh.logs).toEqual([
    "gh version ended with ok after 0 ms",
    "gh account ended with ok after 0 ms",
  ]);
});

test("a shared reading survives a caller leaving, expires at 60 seconds and a failed refresh clears it", async () => {
  gh.install();
  gh.answer({ ...success, wait: "file" });
  const controller = new AbortController();
  const left = gh.forge.account(gh.request(controller.signal));
  const next = account(true);
  await gh.waitFor(1);
  controller.abort(new Error("gone"));
  await expect(left).rejects.toThrow("gone");
  gh.release();
  expect(await next).toEqual({ state: "signed-in", login: "octocat" });
  gh.answer({ code: 4 });
  gh.clock.advance(59_999);
  expect(await account()).toEqual({ state: "signed-in", login: "octocat" });
  expect(gh.api()).toHaveLength(1);
  gh.clock.advance(1);
  expect(await account()).toMatchObject({ state: "signed-out" });
  await expect(gh.forge.findPullRequest(repository, "topic", gh.request())).rejects.toMatchObject({
    code: "forge_signed_out",
  });
  gh.answer({ code: 1, stderr: "gh: Bad credentials (HTTP 401)\nRun gh auth login." });
  expect(await account(true)).toMatchObject({ state: "signed-out" });
  await expect(branch()).rejects.toMatchObject({ code: "forge_signed_out" });
  gh.answer({ code: 1, stderr: "gh: no network" });
  await expect(account(true)).rejects.toMatchObject({
    code: "forge_failed",
    message: "gh: no network",
  });
  gh.answer({ json: { login: "a".repeat(39) } });
  expect(await account()).toEqual({ state: "signed-in", login: "a".repeat(39) });
});

test("four processes run, 32 callers wait and the next is refused before any slot is free", async () => {
  gh.install();
  gh.answer({ wait: "forever" });
  const initial = gh.request();
  const running = Array.from({ length: 4 }, () => branch(initial));
  const waiting = Array.from({ length: 32 }, () =>
    branch({ ...initial, startedAt: initial.startedAt - 500 }),
  );
  const all = Promise.all(
    [...running, ...waiting].map(async (promise) => expect(promise).rejects.toMatchObject(timeout)),
  );
  await expect(branch()).rejects.toMatchObject({
    code: "forge_busy",
    message: "The server is making too many GitHub calls. Try again in a moment.",
  });
  await gh.waitFor(4);
  expect(gh.calls()).toHaveLength(5);
  gh.clock.advance(29_500);
  await vi.waitFor(() => expect(gh.clock.pending).toBe(4));
  gh.clock.advance(499);
  for (const { pid } of gh.api()) expect(existsSync(`/proc/${pid}`)).toBe(true);
  gh.clock.advance(1);
  await all;
  expect(gh.api()).toHaveLength(4);
  for (const { pid } of gh.api()) expect(existsSync(`/proc/${pid}`)).toBe(false);
  await expect(branch(initial)).rejects.toMatchObject(timeout);
  expect(gh.calls()).toHaveLength(5);
  gh.answer(success);
  expect(await branch()).toBe("main");
});

test("a queued call loses its place on abort and another gets the next free slot", async () => {
  gh.install();
  gh.answer({ ...success, wait: "file" });
  const controller = new AbortController();
  const requests = Array.from({ length: 4 }, () => branch());
  await gh.waitFor(4);
  const left = branch(gh.request(controller.signal));
  const next = branch();
  controller.abort(new Error("cancel"));
  await expect(left).rejects.toThrow("cancel");
  gh.release();
  expect(await Promise.all([...requests, next])).toEqual(Array(5).fill("main"));
  expect(gh.api()).toHaveLength(5);
  expect(gh.clock.pending).toBe(0);
});

test("a delayed timer cannot start a command after its deadline", async () => {
  gh.install();
  gh.answer({ ...success, wait: "file" });
  const running = Array.from({ length: 4 }, () => branch());
  await gh.waitFor(4);
  const request = gh.request();
  const queued = branch({ ...request, startedAt: request.startedAt - 1000 });
  gh.clock.jump(29_000);
  gh.release();
  await expect(queued).rejects.toMatchObject(timeout);
  await Promise.all(running);
  expect(gh.api()).toHaveLength(4);
});

test("an abort kills a stuck version probe and the next call retries", async () => {
  gh.install();
  gh.answer(success, {}, { wait: "forever" });
  const controller = new AbortController();
  const first = branch(gh.request(controller.signal));
  await vi.waitFor(() => expect(gh.calls()).toHaveLength(1), { timeout: 10_000 });
  controller.abort(new Error("stop"));
  await expect(first).rejects.toThrow("stop");
  await vi.waitFor(() => expect(existsSync(`/proc/${gh.calls()[0]!.pid}`)).toBe(false));
  gh.answer(success);
  expect(await branch()).toBe("main");
});

test("4 MiB of stdout fits, one byte more ends even a process that never exits", async () => {
  gh.install();
  const bytes = 4 * 1024 * 1024;
  gh.answer({ ...success, bytes });
  expect(await branch()).toBe("main");
  gh.answer({ ...success, bytes: bytes + 1, wait: "forever" });
  await expect(branch()).rejects.toMatchObject({ code: "too_large" });
  expect(existsSync(`/proc/${gh.api()[1]!.pid}`)).toBe(false);
  gh.answer({ stdout: "not JSON" });
  await expect(branch()).rejects.toMatchObject({ code: "forge_failed" });
});

test("only the last 16 KiB of stderr contributes to the bounded, redacted message", async () => {
  gh.install();
  const folder = "/projects/private";
  const text = `error: https://ada:secret@example.org/${folder} ${gh.env.HOME} <token> \u0007github_pat_abc def`;
  gh.answer({ code: 1, stderr: `error: discarded\n${"x".repeat(16 * 1024)}\n${text}\nwarnings` });
  await expect(branch({ ...gh.request(), folders: [folder] })).rejects.toMatchObject({
    code: "forge_failed",
    message: "error: https://***@example.org/the folder the folder *** *** def",
  });
  gh.answer({ code: 1, stderr: `error: ignored\n${"a".repeat(16 * 1024)}` });
  await expect(branch()).rejects.toMatchObject({ message: "a".repeat(500) });
  gh.answer({ code: 1, stderr: `error: first\n${"🌊".repeat(600)}` });
  await expect(branch()).rejects.toMatchObject({ message: "error: first" });
  gh.answer({ code: 1, stderr: "🌊".repeat(501) });
  await expect(branch()).rejects.toMatchObject({ message: "🌊".repeat(500) });
  expect(gh.logs.slice(1)).toEqual(
    Array(4).fill("gh defaultBranch ended with forge_failed after 0 ms"),
  );
});

test("a missing repository or pull request has one message", async () => {
  gh.install();
  gh.answer({ code: 1, stderr: "gh: Not Found (HTTP 404)" });
  for (const run of [() => branch(), () => gh.forge.readPullRequest(repository, 1, gh.request())]) {
    await expect(run()).rejects.toMatchObject({
      code: errorCode.notFound,
      message: "GitHub has no such pull request, or this sign-in cannot see it.",
    });
  }
});

test("version output accepts 4 MiB and stops at the next byte before calling user", async () => {
  gh.install();
  const stdout = "gh version 2.45.0";
  const bytes = 4 * 1024 * 1024;
  gh.answer(success, {}, { stdout, bytes: bytes + 1 });
  await expect(account()).rejects.toMatchObject({ code: "too_large" });
  expect(gh.api()).toHaveLength(0);
  expect(gh.logs).toEqual(["gh version ended with too_large after 0 ms"]);
  gh.answer(success, {}, { stdout, bytes });
  expect(await account()).toEqual({ state: "signed-in", login: "octocat" });
});

test.each([
  { code: 1, stderr: "gh: cannot read configuration", reason: "gh: cannot read configuration" },
  { code: 0, stdout: "unknown", reason: "The server cannot read the GitHub CLI version." },
])(
  "an unsuccessful version reading is logged and retried (exit $code)",
  async ({ reason, ...version }) => {
    gh.install();
    gh.answer(success, {}, version);
    await expect(account()).rejects.toMatchObject({ code: "forge_failed", message: reason });
    expect(gh.logs).toEqual(["gh version ended with forge_failed after 0 ms"]);
    gh.answer(success);
    expect(await account(true)).toEqual({ state: "signed-in", login: "octocat" });
    expect(gh.calls().map((call) => call.args[0])).toEqual(["--version", "--version", "api"]);
  },
);

test.each([
  { stderr: "gh: Not Found (HTTP 404)", status: 404 },
  { stderr: "warning: HTTP 401 during an earlier request\ngh: service unavailable", status: 503 },
  {
    stderr: "warning: HTTP 401 during an earlier request\ngh: service unavailable (HTTP 503)",
    status: undefined,
  },
])("user request errors are retried on the next call ($status)", async ({ stderr, status }) => {
  gh.install();
  gh.answer({ code: 1, stderr, json: { status } });
  await expect(account()).rejects.toMatchObject({
    code: "forge_failed",
    message: stderr.split("\n").at(-1),
  });
  gh.answer(success);
  expect(await account()).toEqual({ state: "signed-in", login: "octocat" });
  expect(gh.api()).toHaveLength(2);
});

test("a structured authentication response takes precedence over warnings", async () => {
  gh.install();
  gh.answer({
    code: 1,
    stderr: "warning: HTTP 404\ngh: credentials expired",
    json: { status: "401" },
  });
  expect(await account()).toMatchObject({ state: "signed-out" });
});

test("the sign-in login can include an underscore", async () => {
  gh.install();
  gh.answer({ json: { login: "example_corp" } });
  expect(await account()).toEqual({ state: "signed-in", login: "example_corp" });
});
