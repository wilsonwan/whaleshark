import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { ForgeSignInChange, Reply } from "@whaleshark/protocol";
import { setupConnection, setupHandlers } from "./test-connection.ts";
import { TestClock } from "./test-sessions.ts";
import { isRunning } from "./test-session-server.ts";

type Peer = ReturnType<typeof setupConnection>;

const token = "ghp_ExampleOnlyFakeCredentialForTesting";
const code = "1A2B-3C4D";
const prompt = `echo "! First copy your one-time code: ${code}"
echo "Open this URL to continue in your web browser: https://github.com/login/device"`;
const wait = `while [ ! -e "$HOME/approve" ]; do /bin/sleep 0.02; done`;
const succeed = `${prompt}
${wait}
: > "$HOME/signed-in"
echo "✓ Logged in as octocat"`;

let home: string;
let clock: TestClock;
let logs: string[];
let env: Record<string, string>;
let peers: Peer[];
let stop: (() => Promise<void>)[];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "gh-sign-in-"));
  clock = new TestClock();
  logs = [];
  peers = [];
  stop = [];
  env = { HOME: home, PATH: home };
  gh(succeed);
});

afterEach(async () => {
  for (const peer of peers) peer.connection.closed();
  await Promise.all(stop.map((end) => end()));
  rmSync(home, { recursive: true, force: true });
});

function gh(login: string, { version = "2.45.0", setUpGit = "exit 0", user = "" } = {}) {
  writeFileSync(
    join(home, "gh"),
    `#!/bin/bash
if [ "$1" != --version ] && [ "$1" != api ]; then
  echo "$*" >> "$HOME/calls"
  /usr/bin/env > "$HOME/env"
fi
case "$1 $2" in
"--version "*) echo "gh version ${version}" ;;
"api user")
  ${user}
  if [ -e "$HOME/signed-in" ]; then
    printf 'HTTP/2.0 200 OK\\r\\n\\r\\n{"login":"octocat"}'
  else
    printf 'HTTP/2.0 401 Unauthorized\\r\\n\\r\\n{"message":"Bad credentials"}'
    exit 1
  fi ;;
"auth login")
  echo $$ > "$HOME/pid"
  ${login}
  ;;
"auth setup-git") ${setUpGit} ;;
esac
`,
    { mode: 0o700 },
  );
}

const approve = () => writeFileSync(join(home, "approve"), "");
const calls = () => readFileSync(join(home, "calls"), "utf8").trim().split("\n");

function shared() {
  return setupHandlers({
    home,
    dataDir: join(home, "data"),
    sessionClock: clock,
    environment: async () => env,
    log: (line) => logs.push(line),
    onStop: (end) => stop.push(end),
  });
}

function connect(handlers = shared()) {
  const peer = setupConnection({ handlers });
  peers.push(peer);
  peer.hello();
  return peer;
}

let id = 0;
async function call(peer: Peer, method: string, params: Record<string, unknown>) {
  const request = ++id;
  peer.request(request, method, params);
  return vi.waitFor(() => {
    const reply = peer.sent.find((m): m is Reply => m.type === "reply" && m.id === request);
    if (!reply) throw new Error("Missing reply");
    return reply;
  });
}

async function begin(peer: Peer, git = true) {
  const reply = await call(peer, "forge.signIn", { forge: "github", git });
  expect(reply.error).toBeUndefined();
  return reply.result!.run as string;
}

function changes(peer: Peer) {
  return peer.sent.flatMap((message) =>
    message.type === "event" && message.name === "forge.signInChanged"
      ? [message.data as { run: string; change: ForgeSignInChange }]
      : [],
  );
}

function reach(peer: Peer, state: ForgeSignInChange["state"]) {
  return vi.waitFor(
    () => {
      const found = changes(peer).find(({ change }) => change.state === state);
      if (!found) throw new Error(`Not ${state}: ${JSON.stringify(changes(peer))}`);
      return found.change;
    },
    { timeout: 5000 },
  );
}

test("the code and link arrive, and the account is read again after the approval", async () => {
  const peer = connect();
  const before = await call(peer, "forge.account", { forge: "github" });
  expect(before.result).toMatchObject({ state: "signed-out" });
  const run = await begin(peer);
  expect(await reach(peer, "waiting")).toEqual({
    state: "waiting",
    code,
    link: "https://github.com/login/device",
  });
  approve();
  expect(await reach(peer, "signed-in")).toEqual({
    state: "signed-in",
    login: "octocat",
    git: "set-up",
  });
  expect(changes(peer).map((entry) => entry.run)).toEqual([run, run]);
  expect(calls()).toEqual([
    "auth login --hostname github.com --git-protocol https --web --scopes workflow",
    "auth setup-git --hostname github.com",
  ]);
  const after = await call(peer, "forge.account", { forge: "github" });
  expect(after.result).toEqual({ state: "signed-in", login: "octocat" });
});

test("Git is left alone when the person says so", async () => {
  const peer = connect();
  await begin(peer, false);
  approve();
  expect(await reach(peer, "signed-in")).toMatchObject({ git: "left-alone" });
  expect(calls()).toEqual(["auth login --hostname github.com --git-protocol https --web"]);
});

test("a failure to set up Git still leaves GitHub signed in", async () => {
  gh(succeed, { setUpGit: "exit 1" });
  const peer = connect();
  await begin(peer);
  approve();
  expect(await reach(peer, "signed-in")).toMatchObject({ login: "octocat", git: "failed" });
});

test("no secret, screen or debug switch reaches the command", async () => {
  Object.assign(env, {
    GH_DEBUG: "api",
    DEBUG: "1",
    GH_HOST: "example.org",
    GH_BROWSER: "firefox",
    BROWSER: "firefox",
    DISPLAY: ":0",
    WAYLAND_DISPLAY: "wayland-0",
    GH_ENTERPRISE_TOKEN: token,
    SERVICE_PASSWORD: token,
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus",
  });
  const peer = connect();
  await begin(peer);
  await reach(peer, "waiting");
  const names = readFileSync(join(home, "env"), "utf8")
    .split("\n")
    .map((line) => line.split("=")[0]);
  for (const name of [
    "GH_DEBUG",
    "DEBUG",
    "GH_HOST",
    "GH_BROWSER",
    "BROWSER",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "GH_ENTERPRISE_TOKEN",
    "SERVICE_PASSWORD",
  ])
    expect(names).not.toContain(name);
  expect(names).toEqual(expect.arrayContaining(["GH_PROMPT_DISABLED", "DBUS_SESSION_BUS_ADDRESS"]));
});

test("neither the code nor a token is in the log or in a message", async () => {
  gh(`${prompt}\necho "error: token ${token} in ${home}/hosts.yml"\nexit 1`);
  const peer = connect();
  await begin(peer);
  const failed = await reach(peer, "failed");
  expect(failed).toMatchObject({ message: expect.stringContaining("error: token") });
  const said = JSON.stringify(failed) + logs.join("\n");
  for (const secret of [token, home, code]) expect(said).not.toContain(secret);
});

test("a link that does not lead to github.com is not offered", async () => {
  gh(`echo "code: ${code}"\necho "Open https://github.com.example.org/login"\n${wait}`);
  const peer = connect();
  await begin(peer);
  await vi.waitFor(() => expect(existsSync(join(home, "pid"))).toBe(true));
  clock.advance(30_000);
  expect(await reach(peer, "failed")).toMatchObject({
    message: expect.stringContaining("gave no one-time code"),
  });
  expect(changes(peer)).toHaveLength(1);
});

test("a server with a token of its own keeps it, and says so", async () => {
  env.GH_TOKEN = token;
  const reply = await call(connect(), "forge.signIn", { forge: "github", git: true });
  expect(reply.error).toMatchObject({
    code: "not_allowed",
    message: expect.stringContaining("GH_TOKEN"),
  });
  expect(existsSync(join(home, "calls"))).toBe(false);
});

test("without gh, or with one that is too old, nothing starts", async () => {
  gh(succeed, { version: "2.44.0" });
  const old = await call(connect(), "forge.signIn", { forge: "github", git: true });
  expect(old.error).toMatchObject({
    code: "forge_unavailable",
    message: expect.stringContaining("2.44.0"),
  });
  rmSync(join(home, "gh"));
  const missing = await call(connect(), "forge.signIn", { forge: "github", git: true });
  expect(missing.error).toMatchObject({
    code: "forge_unavailable",
    message: expect.stringContaining("not installed"),
  });
});

test("one sign-in runs at a time, and only its own connection sees or stops it", async () => {
  const handlers = shared();
  const [first, second] = [connect(handlers), connect(handlers)];
  const run = await begin(first);
  await reach(first, "waiting");
  const other = await call(second, "forge.signIn", { forge: "github", git: true });
  expect(other.error?.code).toBe("setup_busy");
  expect((await call(second, "forge.signInStop", { run })).error?.code).toBe("not_found");
  expect((await call(first, "forge.signInStop", { run })).error).toBeUndefined();
  await reach(first, "stopped");
  expect(changes(second)).toEqual([]);
  await begin(second);
  await reach(second, "waiting");
});

test("closing the connection stops a sign-in that waits", async () => {
  const handlers = shared();
  const peer = connect(handlers);
  await begin(peer);
  await reach(peer, "waiting");
  const pid = Number(readFileSync(join(home, "pid"), "utf8"));
  peer.connection.closed();
  await vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 5000 });
  const next = connect(handlers);
  await vi.waitFor(() => begin(next), { timeout: 5000 });
});

test("a code nobody uses ends after fifteen minutes", async () => {
  const peer = connect();
  await begin(peer);
  await reach(peer, "waiting");
  clock.advance(15 * 60_000);
  await reach(peer, "timed-out");
});

test("a sign-in that GitHub does not take in the end is a failure", async () => {
  gh(`${prompt}\nexit 0`);
  const peer = connect();
  await begin(peer);
  expect(await reach(peer, "failed")).toMatchObject({
    message: expect.stringContaining("still not signed in"),
  });
});
