import { existsSync, readFileSync } from "node:fs";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { GhRunner, MinuteCache } from "./forge-run.ts";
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
      "gh 2.44.0 is older than 2.45.0, the oldest Whaleshark works with. Update gh on this connection.",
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
    { args: ["api", "user", "--hostname", "github.com", "--include"], input: "" },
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

const limitMessage = "GitHub's rate limit for this sign-in is used up. Try again in a few minutes.";

function until(time: number) {
  const reset = new Date(time);
  const hour = String(reset.getHours()).padStart(2, "0");
  const minute = String(reset.getMinutes()).padStart(2, "0");
  return `GitHub's rate limit for this sign-in is used up until ${hour}:${minute}. Try again then.`;
}

test.each([
  { status: 403, reset: 1200, seconds: 1200 },
  { status: 429, reset: 90, seconds: 90 },
  { status: 429, reset: 5 * 3600, seconds: 3600 },
  { status: 403, reset: 0, seconds: 60 },
  { status: 403, reset: -1, seconds: 60 },
  { status: 429, reset: "invalid", seconds: 60 },
  { status: 429, reset: undefined, seconds: 60 },
])(
  "HTTP $status blocks even cached and forced reads until reset ($reset)",
  async ({ status, reset, seconds }) => {
    gh.install();
    gh.answer({ ...success, status: 200, headers: { "X-RateLimit-Remaining": "0" } });
    expect(await account()).toMatchObject({ state: "signed-in" });
    const now = gh.clock.now();
    const time = typeof reset === "number" ? String(now / 1000 + reset) : reset;
    gh.answer({
      code: 1,
      status,
      headers: {
        "X-Ratelimit-Remaining": "0",
        ...(time ? { "x-RATELIMIT-reset": time } : {}),
      },
      json: { status: "401" },
    });
    const error = {
      code: "forge_rate_limited",
      message: typeof reset === "number" && reset > 0 ? until(now + seconds * 1000) : limitMessage,
    };
    await expect(branch()).rejects.toMatchObject(error);
    gh.answer(success);
    await expect(account()).rejects.toMatchObject(error);
    gh.clock.advance(seconds * 1000 - 1);
    await expect(account(true)).rejects.toMatchObject(error);
    await Promise.all(
      Array.from({ length: 100 }, () => expect(branch()).rejects.toMatchObject(error)),
    );
    expect(gh.calls().map(({ args }) => args[1])).toEqual([undefined, "user", "repos/acme/widget"]);
    expect(gh.logs).toEqual([
      "gh version ended with ok after 0 ms",
      "gh account ended with ok after 0 ms",
      "gh defaultBranch ended with forge_rate_limited after 0 ms",
    ]);
    gh.clock.advance(1);
    expect(await branch()).toBe("main");
  },
);

test.each([
  { status: 429, retry: "33", seconds: 33 },
  { status: 403, retry: undefined, seconds: 60 },
  { status: 403, retry: "-10", seconds: 60 },
])(
  "secondary limits honour Retry-After ($retry), independently of the primary reset",
  async ({ status, retry, seconds }) => {
    gh.install();
    gh.answer({
      status,
      code: 1,
      headers: {
        "x-ratelimit-remaining": "175",
        "x-ratelimit-reset": String(gh.clock.now() / 1000 + 300),
        ...(retry ? { "Retry-After": retry } : {}),
      },
      json: { message: "You have exceeded a secondary rate limit." },
    });
    const error = {
      code: "forge_rate_limited",
      message: retry === "33" ? until(gh.clock.now() + 33_000) : limitMessage,
    };
    await expect(branch()).rejects.toMatchObject(error);
    gh.answer(success);
    gh.clock.advance(seconds * 1000 - 1);
    await expect(branch()).rejects.toMatchObject(error);
    expect(gh.api()).toHaveLength(1);
    gh.clock.advance(1);
    expect(await branch()).toBe("main");
  },
);

test("a cooldown that starts during the version probe prevents the API call", async () => {
  gh.install();
  gh.answer(success);
  await branch();
  gh.clock.advance(59_999);
  gh.answer(
    success,
    { user: { status: 429, wait: "file" } },
    { stdout: "gh version 2.45.0", wait: "probe" },
  );
  const limited = { code: "forge_rate_limited" };
  const first = expect(account()).rejects.toMatchObject(limited);
  await gh.waitFor(2);
  gh.clock.advance(1);
  const second = expect(branch()).rejects.toMatchObject(limited);
  await vi.waitFor(
    () =>
      expect(gh.calls().map((call) => call.args[0])).toEqual([
        "--version",
        "api",
        "api",
        "--version",
      ]),
    { timeout: 10_000 },
  );
  gh.release();
  await first;
  gh.releaseProbe();
  await second;
  expect(gh.api()).toHaveLength(2);
}, 30000);

test("a shorter limit arriving last cannot shorten the cooldown", async () => {
  gh.install();
  const limit = (seconds: number) => ({
    status: 403,
    code: 1,
    headers: {
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": String(gh.clock.now() / 1000 + seconds),
    },
  });
  gh.answer(success, { "repos/acme/widget": { ...limit(31), wait: "file" }, user: limit(120) });
  const shorter = expect(branch()).rejects.toMatchObject({ code: "forge_rate_limited" });
  await gh.waitFor(1);
  const error = { code: "forge_rate_limited", message: until(gh.clock.now() + 120_000) };
  await expect(account()).rejects.toMatchObject(error);
  gh.release();
  await shorter;
  gh.answer(success);
  gh.clock.advance(119_999);
  await expect(branch()).rejects.toMatchObject(error);
  expect(gh.api()).toHaveLength(2);
  gh.clock.advance(1);
  expect(await branch()).toBe("main");
});

test("a limit reached while calls wait drains the queue without launching a probe or API call", async () => {
  gh.install();
  gh.answer({ status: 403, headers: { "x-ratelimit-remaining": "0" }, code: 1, wait: "file" });
  const requests = Array.from({ length: 36 }, () =>
    expect(branch()).rejects.toMatchObject({
      code: "forge_rate_limited",
      message: limitMessage,
    }),
  );
  await gh.waitFor(4);
  gh.release();
  await Promise.all(requests);
  expect(gh.calls()).toHaveLength(5);
  expect(gh.clock.pending).toBe(0);
});

test("an ordinary 403 denies only this call, and headers stay out of errors and logs", async () => {
  gh.install();
  gh.answer({ code: 1, status: 403, json: { message: "Resource not accessible by integration" } });
  await expect(branch()).rejects.toMatchObject({
    code: "forge_no_permission",
    message: "This GitHub sign-in may not do that in this repository.",
  });
  gh.answer({ status: 502, headers: { "X-Trace": "private" }, stderr: "gh: unavailable" });
  await expect(branch()).rejects.toMatchObject({
    code: "forge_failed",
    message: "gh: unavailable",
  });
  gh.answer({ stdout: 'HTTP/1.1 200 OK\nX-Trace: private\n\n{"default_branch":"main"}' });
  expect(await branch()).toBe("main");
  expect(gh.logs.join("\n")).not.toContain("private");
});

test("response status overrides body and stderr, while an account 404 remains a failure", async () => {
  gh.install();
  gh.answer({ status: 401, code: 1, json: { status: "404" }, stderr: "gh: Not Found (HTTP 404)" });
  expect(await account()).toMatchObject({ state: "signed-out" });
  gh.answer({ status: 404, code: 1, json: { status: "401" }, stderr: "gh: Not found" });
  await expect(account(true)).rejects.toMatchObject({ code: "forge_failed" });
  await expect(branch()).rejects.toMatchObject({ code: "not_found" });
});

test("a 401 on a repository call invalidates the previous login", async () => {
  gh.install();
  gh.answer({ json: { login: "first-user" } });
  expect(await account()).toEqual({ state: "signed-in", login: "first-user" });
  gh.answer({ status: 401, code: 1 });
  await expect(branch()).rejects.toMatchObject({ code: "forge_signed_out" });
  gh.answer({ json: { login: "next-user" } });
  expect(await account()).toEqual({ state: "signed-in", login: "next-user" });
});

test("the 4 MiB stdout limit includes the status line and headers", async () => {
  gh.install();
  const header = "HTTP/2.0 200\r\nX-Key: value\r\n\r\n";
  const bytes = 4 * 1024 * 1024 - Buffer.byteLength(header);
  const answer = { ...success, status: 200, headers: { "X-Key": "value" } };
  gh.answer({ ...answer, bytes });
  expect(await branch()).toBe("main");
  gh.answer({ ...answer, bytes: bytes + 1 });
  await expect(branch()).rejects.toMatchObject({ code: "too_large" });
});

test.each(["", "not JSON"])(
  "the runner rejects a successful read without JSON before mapping (%j)",
  async (stdout) => {
    gh.install();
    gh.answer({ status: 200, stdout });
    await expect(graphql()()).rejects.toMatchObject({
      code: "forge_failed",
      message: "GitHub gave an answer the server cannot read.",
    });
  },
);

function graphql() {
  const runner = new GhRunner({
    clock: gh.clock,
    environment: async () => gh.env,
    log: (line) => gh.logs.push(line),
  });
  return (request = gh.request()) =>
    runner.api(request, "readIssue", "graphql", (reply) => reply, {
      query: "query Item($id: ID!) { node(id: $id) { id } }",
      variables: { id: "madeUp" },
    });
}

test.each([
  { code: 0, detail: { type: "RATE_LIMITED" } },
  { code: 1, detail: { extensions: { code: "RATE_LIMITED" } } },
  { code: 0, detail: { message: "API rate limit exceeded" } },
])("GraphQL rate errors in an HTTP 200 block the next call ($detail)", async ({ code, detail }) => {
  gh.install();
  const read = graphql();
  const reset = gh.clock.now() + 120_000;
  gh.answer({
    code,
    status: 200,
    headers: { "x-ratelimit-reset": String(reset / 1000) },
    json: { data: {}, errors: [{ type: "OTHER" }, detail] },
  });
  const error = { code: "forge_rate_limited", message: until(reset) };
  await expect(read()).rejects.toMatchObject(error);
  gh.clock.advance(119_999);
  await expect(read()).rejects.toMatchObject(error);
  expect(gh.api()).toHaveLength(1);
  gh.clock.advance(1);
  gh.answer({ json: { data: {} } });
  expect(await read()).toEqual({ data: {} });
});

test.each([0, 1])("a secondary limit at GraphQL error index %i uses Retry-After", async (index) => {
  gh.install();
  const read = graphql();
  const errors = [{ message: "Unrelated error" }];
  errors.splice(index, 0, { message: "You have exceeded a secondary rate limit." });
  gh.answer({
    status: 200,
    headers: {
      "Retry-After": "31",
      "X-RateLimit-Remaining": "10",
      "X-RateLimit-Reset": String(gh.clock.now() / 1000 + 1200),
    },
    json: { data: {}, errors },
  });
  const error = { code: "forge_rate_limited", message: until(gh.clock.now() + 31_000) };
  await expect(read()).rejects.toMatchObject(error);
  gh.clock.advance(30_999);
  await expect(read()).rejects.toMatchObject(error);
  expect(gh.api()).toHaveLength(1);
  gh.clock.advance(1);
  gh.answer({ json: { data: {} } });
  expect(await read()).toEqual({ data: {} });
});

test("GraphQL errors reject partial answers and translate a missing item", async () => {
  gh.install();
  const read = graphql();
  for (const errors of [[{ message: `bad ${token}` }], "wrong shape", [null]]) {
    gh.answer({ status: 200, json: { data: { node: {} }, errors } });
    await expect(read()).rejects.toMatchObject({
      code: "forge_failed",
      message: expect.not.stringContaining(token),
    });
  }
  for (const answer of [
    { status: 404 },
    { status: 200, json: { errors: [{ type: "NOT_FOUND" }] } },
  ]) {
    gh.answer(answer);
    await expect(read()).rejects.toMatchObject({
      code: "not_found",
      message: "GitHub has no such issue or pull request, or this sign-in cannot see it.",
    });
  }
});

test("a second GraphQL page has only the time left from the first one", async () => {
  gh.install();
  const read = graphql();
  const request = gh.request();
  gh.answer({}, { Item: [{ json: { data: {} } }, { wait: "forever" }] });
  expect(await read(request)).toEqual({ data: {} });
  gh.clock.advance(29_999);
  const second = read(request);
  await gh.waitFor(2);
  gh.clock.advance(1);
  await expect(second).rejects.toMatchObject(timeout);
  await expect(read(request)).rejects.toMatchObject(timeout);
  expect(gh.api()).toHaveLength(2);
});

test("clearing the account prevents a late reading from replacing its successor", async () => {
  const cache = new MinuteCache<string>();
  let resolve!: (value: string) => void;
  const old = new Promise<string>((done) => {
    resolve = done;
  });
  const stored: string[] = [];
  const get = (read: () => Promise<string>) =>
    cache.get(gh.clock, gh.request().signal, read, false, (value) => stored.push(value));
  const earlier = get(() => old);
  cache.clear();
  expect(await get(async () => "current")).toBe("current");
  resolve("previous");
  await earlier;
  expect(await get(async () => "another")).toBe("current");
  expect(stored).toEqual(["current"]);
});
