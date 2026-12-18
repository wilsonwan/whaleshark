import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  ClaudeResets,
  chooseAgainText,
  claudeGrants,
  claudeSignIn,
  signInAgainText,
} from "./claude-code-resets.ts";

const now = Date.parse("2026-12-15T00:00:00Z");
const home = "/home/person";
const token = "secret-token-value";
const signInFiles = (folder = join(home, ".claude"), accountFolder = home) => ({
  [join(folder, ".credentials.json")]: JSON.stringify({
    claudeAiOauth: { accessToken: token, expiresAt: now + 3_600_000 },
  }),
  [join(accountFolder, ".claude.json")]: JSON.stringify({
    oauthAccount: { organizationUuid: "org-1", accountUuid: "acct-1" },
  }),
});
const reader = (files: Record<string, string>) => async (path: string) => {
  const text = files[path];
  if (text === undefined) throw new Error("missing");
  return text;
};
const grant = {
  id: "grant_weekly",
  type: "weekly",
  usable_now: true,
  paused: false,
  resets_left: 1,
  gives_back_weekly: false,
  clears: ["seven_day"],
  ends_at: "2026-12-16T04:59:00Z",
};
const usage = {
  cedar_ember: {
    eligible: true,
    next_grant_id: "grant_weekly",
    grants: [
      grant,
      { ...grant, id: "grant_fable", type: "weekly", gives_back_weekly: true, ends_at: null },
    ],
  },
};

interface Call {
  url: string;
  init: RequestInit;
}

function service(answers: (() => Response | Promise<Response>)[]) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error("unexpected request");
    return next();
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}
const json =
  (body: unknown, status = 200) =>
  () =>
    Response.json(body, { status });
const env = { HOME: home };
const signal = () => new AbortController().signal;

function resets(answers: (() => Response | Promise<Response>)[], files = signInFiles()) {
  const stub = service(answers);
  const subject = new ClaudeResets({
    fetch: stub.fetch,
    platform: "linux",
    readFile: reader(files),
    now: () => now,
  });
  return { ...stub, subject };
}

test("grants count only when usable, unpaused, with resets left and not ended", () => {
  const grants = [
    grant,
    { ...grant, id: "paused", paused: true },
    { ...grant, id: "later", usable_now: false },
    { ...grant, id: "empty", resets_left: 0 },
    { ...grant, id: "ended", ends_at: "2026-12-14T00:00:00Z" },
    { ...grant, id: "bad id!" },
    { ...grant, id: "fable", gives_back_weekly: true, resets_left: 2 },
    { ...grant, id: "session", type: null, clears: ["five_hour"] },
    { ...grant, id: "full", type: undefined, clears: ["five_hour", "seven_day_opus"] },
    { ...grant, id: "opus", type: null, clears: ["seven_day_opus"] },
    { ...grant, id: "unknown", type: "monthly" },
  ];
  expect(claudeGrants({ cedar_ember: { eligible: true, grants } }, now)).toEqual([
    { id: "grant_weekly", kind: "weekly", count: 1, expiresAt: Date.parse(grant.ends_at) },
    { id: "fable", kind: "fable", count: 2, expiresAt: Date.parse(grant.ends_at) },
    { id: "session", kind: "session", count: 1, expiresAt: Date.parse(grant.ends_at) },
    { id: "full", kind: "full", count: 1, expiresAt: Date.parse(grant.ends_at) },
    { id: "opus", kind: "weekly", count: 1, expiresAt: Date.parse(grant.ends_at) },
  ]);
  expect(claudeGrants({ cedar_ember: { eligible: false, grants } }, now)).toEqual([]);
  expect(claudeGrants({}, now)).toEqual([]);
  expect(claudeGrants({ cedar_ember: null }, now)).toEqual([]);
});

test("the sign-in is read from Claude Code's folders and skipped for other sign-ins", async () => {
  const read = (overrides: Record<string, string>, files = signInFiles(), platform = "linux") =>
    claudeSignIn({
      env: { HOME: home, ...overrides },
      platform: platform as NodeJS.Platform,
      now,
      read: reader(files),
    });
  expect(await read({})).toMatchObject({ state: "ready", token, organization: "org-1" });
  expect(
    await read({ CLAUDE_CONFIG_DIR: "/config" }, signInFiles("/config", "/config")),
  ).toMatchObject({ state: "ready" });
  expect(await read({ CLAUDE_CONFIG_DIR: "/config" })).toEqual({ state: "signed-out" });
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"])
    expect(await read({ [key]: "x" })).toEqual({ state: "unsupported" });
  expect(await read({ ANTHROPIC_BASE_URL: "https://proxy.example" })).toEqual({
    state: "unsupported",
  });
  expect(await read({ ANTHROPIC_BASE_URL: "https://api.anthropic.com" })).toMatchObject({
    state: "ready",
  });
  expect(await read({}, signInFiles(), "darwin")).toEqual({ state: "unsupported" });
  const expired = signInFiles();
  expired[join(home, ".claude", ".credentials.json")] = JSON.stringify({
    claudeAiOauth: { accessToken: token, expiresAt: now },
  });
  expect(await read({}, expired)).toEqual({ state: "signed-out" });
  expect(await read({}, {})).toEqual({ state: "signed-out" });
});

test("a reading sends the token only to Anthropic, refuses redirects and gives opaque handles", async () => {
  const { subject, calls } = resets([json(usage)]);
  const credits = await subject.read(env, signal(), "2.1.347");
  expect(credits).toEqual([
    {
      kind: "weekly",
      count: 1,
      expiresAt: Date.parse(grant.ends_at),
      handle: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/u),
    },
    { kind: "fable", count: 1, expiresAt: null, handle: expect.any(String) },
  ]);
  expect(JSON.stringify(credits)).not.toContain("grant_");
  expect(JSON.stringify(credits)).not.toContain(token);
  expect(calls).toHaveLength(1);
  const [{ url, init }] = calls;
  expect(url).toBe("https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1");
  expect(init).toMatchObject({
    method: "GET",
    redirect: "error",
    headers: {
      authorization: "Bearer " + token,
      "anthropic-beta": "oauth-2025-04-20",
      "user-agent": "claude-cli/2.1.347 (external, cli)",
    },
  });
});

test("a failed or unreadable reading gives no resets", async () => {
  const oversized = () => new Response("x".repeat(300 * 1024));
  const { subject, calls } = resets([
    json({}, 500),
    json({}, 401),
    () => {
      throw new Error("offline");
    },
    oversized,
    () => new Response("not json"),
  ]);
  for (let i = 0; i < 5; i++) expect(await subject.read(env, signal(), "2.1.347")).toEqual([]);
  expect(await subject.read(env, signal(), undefined)).toEqual([]);
  expect(await subject.read({ HOME: home, ANTHROPIC_API_KEY: "k" }, signal(), "2.1.0")).toEqual([]);
  expect(calls).toHaveLength(5);
});

test("a redeem sends the grant of its handle and keeps the request id until a final answer", async () => {
  const { subject, calls } = resets([
    json(usage),
    () => {
      throw new Error("lost");
    },
    json({ result: "unavailable" }),
    json({ result: "reset" }),
    json({ result: "reset" }),
  ]);
  const [weekly] = await subject.read(env, signal(), "2.1.347");
  const redeem = () => subject.redeem(env, signal(), weekly!.handle!, "2.1.347");
  await expect(redeem()).rejects.toThrow("trying again is safe");
  await expect(redeem()).rejects.toThrow("Trying again is safe");
  await redeem();
  await redeem();
  const bodies = calls.slice(1).map(({ url, init }) => {
    expect(url).toBe("https://api.anthropic.com/api/organizations/org-1/reset_rate_limits");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    return JSON.parse(init.body as string) as Record<string, string>;
  });
  expect(bodies.map((b) => [b.program, b.grant_id])).toEqual(
    Array.from({ length: 4 }, () => ["cedar_ember", "grant_weekly"]),
  );
  const ids = bodies.map((b) => b.request_id);
  expect(new Set(ids.slice(0, 3)).size).toBe(1);
  expect(ids[3]).not.toBe(ids[0]);
});

test("a redeem shows the service's refusals plainly", async () => {
  const answers = [
    ["already_used", "already used"],
    ["not_limited", "not limited"],
    ["ineligible", "cannot use"],
    ["cooldown", "wait"],
  ] as const;
  const { subject } = resets([
    json(usage),
    ...answers.map(([result]) => json({ result })),
    json({}, 429),
    json({}, 401),
    json({}, 403),
    json({ result: "something-new" }),
  ]);
  const [weekly] = await subject.read(env, signal(), "2.1.347");
  const redeem = () => subject.redeem(env, signal(), weekly!.handle!, "2.1.347");
  for (const [, text] of answers) await expect(redeem()).rejects.toThrow(text);
  await expect(redeem()).rejects.toThrow("try again later");
  await expect(redeem()).rejects.toThrow(signInAgainText);
  await expect(redeem()).rejects.toThrow(signInAgainText);
  await expect(redeem()).rejects.toThrow("did not confirm");
});

test("a handle from another sign-in, another start or none is refused without a request", async () => {
  const first = resets([json(usage)]);
  const [weekly] = await first.subject.read(env, signal(), "2.1.347");
  const handle = weekly!.handle!;
  const restarted = resets([]);
  await expect(restarted.subject.redeem(env, signal(), handle, "2.1.347")).rejects.toThrow(
    chooseAgainText,
  );
  const other = signInFiles();
  other[join(home, ".claude.json")] = JSON.stringify({
    oauthAccount: { organizationUuid: "org-2", accountUuid: "acct-2" },
  });
  const switched = new ClaudeResets({
    fetch: first.fetch,
    platform: "linux",
    readFile: reader(other),
    now: () => now,
  });
  await expect(switched.redeem(env, signal(), handle, "2.1.347")).rejects.toThrow(chooseAgainText);
  await expect(first.subject.redeem(env, signal(), "z".repeat(32), "2.1.347")).rejects.toThrow(
    chooseAgainText,
  );
  await expect(resets([], {}).subject.redeem(env, signal(), handle, "2.1.347")).rejects.toThrow(
    signInAgainText,
  );
  expect(first.calls).toHaveLength(1);
  expect(restarted.calls).toHaveLength(0);
});
