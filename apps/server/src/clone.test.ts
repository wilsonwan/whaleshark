import { randomUUID } from "node:crypto";
import {
  chmodSync,
  constants,
  closeSync,
  openSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cloneAddress, encodeMessage, events, methods, type Clone } from "@whaleshark/protocol";
import { afterEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { Clones, recoverClones } from "./clone.ts";
import { Directory } from "./directory.ts";
import { Folders } from "./folders.ts";
import { gitBusyMessage, gitRunner, type GitCommand, type RunGit } from "./git-run.ts";
import {
  commitAll,
  git,
  initRepository,
  pathWith,
  testGitEnvironment,
  write,
  writeGitWrapper,
} from "./git-test-support.ts";
import { authenticationPhrases } from "./git-write.ts";
import { MethodError } from "./method-error.ts";
import { Projects } from "./projects.ts";
import { memoryDatabase } from "./test-connection.ts";
import {
  connect,
  dataDir,
  folder,
  home,
  refusal,
  root,
  start,
  stop,
  useSessionServers,
} from "./test-session-server.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";
import { withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60000 });
useSessionServers();

const remote = "ssh://git@example.test/repos/private.git";
const source = (name = "copy", url = remote) => ({ url, parent: folder, name });
const read = (path: string) => readFileSync(path, "utf8");
const temporary = (id: string) => join(folder, ".whaleshark-clone-" + id);
const records = () => join(dataDir, "clones.json");

function localSource(empty = false) {
  const env = testGitEnvironment(root);
  const bare = join(root, "bare");
  git(env, root, "init", "--bare", bare);
  if (!empty) {
    const work = join(root, "work");
    initRepository(env, work);
    write(work, "one", "one");
    commitAll(env, work);
    write(work, "two", "two");
    write(
      work,
      ".gitmodules",
      '[submodule "nested"]\n path = nested\n url = ssh://git@example.test/other\n',
    );
    git(
      env,
      work,
      "update-index",
      "--add",
      "--cacheinfo",
      "160000",
      git(env, work, "rev-parse", "HEAD").trim(),
      "nested",
    );
    git(env, work, "add", "two", ".gitmodules");
    git(env, work, "commit", "-m", "second");
    git(env, work, "push", bare, "main");
  }
  const transport = join(home, "transport");
  writeFileSync(
    transport,
    `#!/bin/sh
if [ "$1" = -o ] && [ "$2" = SendEnv=GIT_PROTOCOL ]; then shift 2; fi
if [ "$#" != 2 ] || [ "$1" != git@example.test ] || [ "$2" != "git-upload-pack '/repos/private.git'" ]; then
  echo unexpected > "$HOME/unexpected"
  exit 1
fi
exec git upload-pack "$HOME/../bare"
`,
    { mode: 0o700 },
  );
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ssh"), '#!/bin/sh\necho unexpected > "$HOME/unexpected"\nexit 1\n', {
    mode: 0o700,
  });
  return {
    ...env,
    PATH: pathWith(env, bin),
    GIT_SSH_COMMAND: transport,
    GIT_SSH_VARIANT: "ssh",
    WHALESHARK_TERMINAL_HOST: "detached",
  };
}

function scripted(script: string) {
  const env = testGitEnvironment(root);
  const bin = join(home, "bin");
  writeGitWrapper(
    bin,
    env,
    `echo called >> "$HOME/calls"
for last; do :; done
if [ "$last" = "--version" ]; then echo 'git version 2.45.0'; exit; fi
`,
    script,
  );
  return { ...env, PATH: pathWith(env, bin), WHALESHARK_TERMINAL_HOST: "detached" };
}

async function ended(client: ProtocolClient, id: string) {
  const event = await client.waitForEvent(
    (event) =>
      event.name === "clones.changed" &&
      event.data.clones.some((item) => item.id === id && item.state !== "running"),
    15000,
  );
  if (event.name !== "clones.changed") throw new Error("Missing clone");
  return event.data.clones.find((item) => item.id === id)!;
}

test("a real checkout publishes the project before completion, without templates, hooks or submodules", async () => {
  const env = localSource();
  const marker = join(home, "hook-ran");
  const hook = `#!/bin/sh\necho ran >> "${marker}"\n`;
  for (const dir of ["hooks", "template/hooks"]) {
    const path = join(home, dir, "post-checkout");
    write(home, dir + "/post-checkout", hook);
    chmodSync(path, 0o700);
  }
  for (const [key, value] of Object.entries({
    "core.hooksPath": join(home, "hooks"),
    "init.templateDir": join(home, "template"),
    "submodule.recurse": "true",
    "clone.defaultRemoteName": "elsewhere",
    "fetch.fsckObjects": "false",
  }))
    git(env, root, "config", "--global", key, value);
  for (const event of [
    "reference-transaction",
    "post-index-change",
    "post-checkout",
    "pre-auto-gc",
  ]) {
    git(env, root, "config", "--global", "hook.test-" + event + ".event", event);
    git(
      env,
      root,
      "config",
      "--global",
      "hook.test-" + event + ".command",
      join(home, "hooks/post-checkout"),
    );
  }
  const server = await start("sessions", env);
  const one = await connect();
  const two = await connect();
  await one.client.call("clones.subscribe", {});
  await two.client.call("clones.subscribe", {});
  await two.client.call("clones.subscribe", {});
  const { clone } = await one.client.call("projects.clone", source("é".repeat(127) + "x"));
  one.close();
  const result = await ended(two, clone);
  expect(result, result.message ?? "").toMatchObject({ state: "done", url: remote, code: null });
  const dest = join(folder, result.name);
  expect(read(join(dest, "one"))).toBe("one");
  expect(read(join(dest, "two"))).toBe("two");
  expect(git(env, dest, "remote")).toBe("origin\n");
  expect(git(env, dest, "remote", "get-url", "origin").trim()).toBe(remote);
  expect(read(join(dest, ".git/config"))).not.toMatch(
    /hooksPath|fsckObjects|interactive|recurse|enabled/i,
  );
  expect(existsSync(join(dest, ".git/hooks/post-checkout"))).toBe(false);
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(join(home, "unexpected"))).toBe(false);
  expect(readdirSync(join(dest, "nested"))).toEqual([]);
  expect(existsSync(temporary(clone))).toBe(false);
  const changes = two.events.filter((event) => event.name === "clones.changed");
  expect(changes.filter((event) => event.data.clones[0]?.state === "done")).toHaveLength(1);
  const index = two.events.findIndex(
    (event) =>
      event.name === "directory.changed" &&
      event.data.entities.some(
        (entity) =>
          entity.kind === "project" &&
          entity.id === result.project &&
          !("removed" in entity.data) &&
          entity.data.path === dest &&
          entity.data.trust === "ask",
      ),
  );
  expect(index).toBeGreaterThanOrEqual(0);
  expect(index).toBeLessThan(two.events.indexOf(changes.at(-1)!));
  expect((await (await connect()).client.call("clones.subscribe", {})).clones).toEqual([result]);
  expect(server.stderr()).toContain("example.test");
  expect(server.stderr()).not.toMatch(/private\.git|git@example|Counting objects/);
  expect(read(records())).toBe("[]");
  await stop(server);
});

test("an empty remote succeeds and an insteadOf rewrite to file is refused even when configured to allow it", async () => {
  const env = localSource(true);
  const client = await subscribe(env);
  expect(
    await ended(client, (await client.client.call("projects.clone", source())).clone),
  ).toMatchObject({ state: "done", phase: "connecting" });
  git(env, root, "config", "--global", "protocol.file.allow", "always");
  git(env, root, "config", "--global", `url.file://${root}/bare.insteadOf`, remote);
  const { clone } = await client.client.call("projects.clone", source("rewritten"));
  expect(await ended(client, clone)).toMatchObject({
    state: "failed",
    code: "git_failed",
    message: expect.stringContaining("not allowed"),
  });
  expect(readdirSync(folder)).toEqual(["copy"]);
});

let subscriptionServer: Awaited<ReturnType<typeof start>> | undefined;
afterEach(async () => {
  const server = subscriptionServer;
  subscriptionServer = undefined;
  if (server) await stop(server);
});

async function subscribe(env: Record<string, string>, setup = "sessions") {
  subscriptionServer = await start(setup, env);
  const client = await connect();
  expect(await client.client.call("clones.subscribe", {})).toEqual({ clones: [] });
  return client;
}

test("only the three raw URL forms are accepted, with bounded users, ports, hosts and paths", () => {
  for (const url of [
    "https://a:1/x",
    "ssh://git@some-host:65535/repo",
    "host:/path",
    "user@host:relative",
    "git@[::1]:relative",
    "https://[2001:db8::1]:443/foo",
    "ssh://[::1]/x",
    "a".repeat(64) + "@" + "h".repeat(253) + ":x",
    "host:" + "🐋".repeat(2043),
  ]) {
    expect(cloneAddress(url)).toHaveProperty("host");
  }
  for (const url of [
    "ssh://@host/p",
    "ssh://-bad@host/x",
    "-bad@host:path",
    "ssh://a@b@c/test",
    "a".repeat(65) + "@host:x",
    "h".repeat(254) + ":x",
    "ssh://host:0/x",
    "ssh://host:65536/x",
    "ssh://host:/x",
    "https://host:1a/x",
    "ssh://[bad]/x",
    "git@-host:repo",
    "host:",
    "https://host/",
    "ssh://host",
    "host:a b",
    "foo\\bar",
    "a/b:c",
    "/a:b",
    "ssh://%2Dhost/foo",
    "ssh://%2Duser@host/x",
    "ssh://a_b/x",
    "C:/drive",
    "git@a:x",
    "httpx://host/foo",
    "foo::bar",
    "file:///foo",
    "[::1]::foo",
  ]) {
    expect(cloneAddress(url), url).toHaveProperty("error");
  }
});

test("all request refusals precede Git, temporary folders and reservations", async () => {
  const client = await subscribe(scripted("exit 1"), "few-projects");
  for (const [url, rule] of [
    ["http://example.test/repo", "protect"],
    ["git://example.test/repo", "protect"],
    ["file:///private", "local path"],
    ["/local/private", "local path"],
    ["./folder", "local path"],
    ["C:/repo", "local path"],
    ["ext::program", "helpers"],
    ["custom::address", "helpers"],
    ["ftp://example.test/private", "Only HTTPS"],
    ["https://person:secret@example.test/private", "Put credentials"],
    ["https://person@example.test/private", "Put credentials"],
    ["-x:repository", "dash"],
    ["ssh://-oProxyCommand=foo/private", "host"],
    ["host:repo\n", "control"],
    ["host:repo\\x", "backslashes"],
    ["host:repo x", "spaces"],
    ["host:" + "a".repeat(2044), "2,048"],
    ["", "2,048"],
  ] as const) {
    const error = await refusal(client.client.call("projects.clone", source("copy", url)));
    expect(error).toMatchObject({ code: "invalid_url", message: expect.stringContaining(rule) });
    if (url) expect(error.message).not.toContain(url);
  }
  for (const name of ["", "-bad", ".", "..", "a/b", "a\n", "é".repeat(128)]) {
    expect((await refusal(client.client.call("projects.clone", source(name)))).code).toBe(
      "invalid_params",
    );
  }
  const locked = join(root, "locked");
  const managed = join(root, "managed");
  mkdirSync(locked, { mode: 0o500 });
  mkdirSync(managed);
  await client.client.call("settings.update", { worktreeFolder: managed });
  write(root, "file");
  symlinkSync(dataDir, join(root, "alias"));
  const strange = join(root, "bad\n");
  mkdirSync(strange);
  let long = root;
  while (long.length < 4050) long += "/" + "a".repeat(Math.min(240, 4049 - long.length));
  mkdirSync(long, { recursive: true });
  for (const [parent, code] of [
    ["relative", "invalid_params"],
    [join(root, "absent"), "not_found"],
    [join(root, "file"), "not_a_folder"],
    [locked, "permission_denied"],
    [dataDir, "not_allowed"],
    [join(root, "alias"), "not_allowed"],
    [managed, "not_allowed"],
    [strange, "not_allowed"],
    [long, "not_allowed"],
  ] as const) {
    expect(
      (await refusal(client.client.call("projects.clone", { ...source(), parent }))).code,
      parent,
    ).toBe(code);
  }
  write(folder, "file");
  mkdirSync(join(folder, "dir"));
  symlinkSync("missing", join(folder, "broken"));
  for (const name of ["file", "dir", "broken"]) {
    expect(await refusal(client.client.call("projects.clone", source(name)))).toEqual({
      code: "already_exists",
      message: `A file or folder named ${name} is already in that folder.`,
    });
  }
  for (const name of ["first", "second", "third"]) {
    const path = join(folder, name);
    mkdirSync(path);
    await client.client.call("projects.add", { path });
    rmSync(path, { recursive: true });
  }
  expect((await refusal(client.client.call("projects.clone", source("first")))).code).toBe(
    "already_added",
  );
  expect((await refusal(client.client.call("projects.clone", source()))).code).toBe(
    "too_many_projects",
  );
  expect(existsSync(join(home, "calls"))).toBe(false);
  expect(existsSync(records())).toBe(false);
  expect(readdirSync(folder).sort()).toEqual(["broken", "dir", "file"]);
});

test("HTTPS uses fixed clone arguments and cannot ask for a password or host key", async () => {
  const env = scripted(`printf '%s\\n' "$@" > "$HOME/args"
if [ -t 0 ] || [ -t 1 ] || [ -t 2 ] || read answer ||
   [ "$GIT_TERMINAL_PROMPT" != 0 ] || [ "\${GIT_ASKPASS-unset}" != "" ] ||
   [ "\${SSH_ASKPASS-unset}" != unset ] || [ "$SSH_ASKPASS_REQUIRE" != never ] ||
   [ "$GCM_INTERACTIVE" != never ] || [ "$LC_MESSAGES" != C ] ||
   [ "$GIT_ALLOW_PROTOCOL" != https:ssh ]; then
   echo prompt > "$HOME/prompt"
   exit 1
fi
echo 'fatal: could not read Username for https://example.test/private: terminal prompts disabled' >&2
exit 1`);
  const client = await subscribe({
    ...env,
    GIT_ASKPASS: "ask",
    SSH_ASKPASS: "ask",
    GIT_ALLOW_PROTOCOL: "file",
  });
  const url = "https://example.test/private";
  const { clone } = await client.client.call("projects.clone", source("copy", url));
  expect(await ended(client, clone)).toMatchObject({
    code: "authentication_failed",
    message: expect.stringContaining("example.test"),
  });
  expect(existsSync(join(home, "prompt"))).toBe(false);
  expect(read(join(home, "args")).trimEnd().split("\n").slice(-24)).toEqual([
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "submodule.recurse=false",
    "-c",
    "hook.reference-transaction.enabled=false",
    "-c",
    "hook.post-index-change.enabled=false",
    "-c",
    "hook.post-checkout.enabled=false",
    "-c",
    "hook.pre-auto-gc.enabled=false",
    "-c",
    "credential.interactive=false",
    "-c",
    "fetch.fsckObjects=true",
    "clone",
    "--progress",
    "--origin=origin",
    "--no-recurse-submodules",
    "--template=" + join(temporary(clone), "template"),
    "--",
    url,
    join(temporary(clone), "repo"),
  ]);
});

const hold = `mkdir "$last" || exit 1
printf 'Receiving objects:  42%% (10/20), 615.04 KiB | x\\r' >&2
echo $$ > "$last/pid"
mkfifo "$last/go"
read answer < "$last/go"
echo complete > "$last/done"`;

async function held(id: string) {
  const path = join(temporary(id), "repo");
  await vi.waitFor(() => expect(existsSync(join(path, "go"))).toBe(true), { timeout: 10000 });
  return Number(read(join(path, "pid")));
}

async function release(id: string) {
  const pipe = await vi.waitFor(
    () => openSync(join(temporary(id), "repo/go"), constants.O_WRONLY | constants.O_NONBLOCK),
    { timeout: 5000 },
  );
  try {
    writeFileSync(pipe, "go\n");
  } finally {
    closeSync(pipe);
  }
}

test("aliases compete for one reservation, two jobs run, either subscriber can cancel and a late destination wins", async () => {
  const alias = join(root, "alias");
  symlinkSync(folder, alias);
  const one = await subscribe(scripted(hold));
  const two = await connect();
  await two.client.call("clones.subscribe", {});
  const results = await Promise.allSettled(
    [folder, alias].map((parent) => one.client.call("projects.clone", { ...source(), parent })),
  );
  expect(results.filter((entry) => entry.status === "rejected")).toMatchObject([
    { reason: { failure: { code: "already_exists" } } },
  ]);
  const first = results.find((entry) => entry.status === "fulfilled")!.value.clone;
  const second = (await two.client.call("projects.clone", source("other"))).clone;
  const pid = await held(first);
  await held(second);
  const progress = (peer: ProtocolClient) =>
    peer.waitForEvent(
      (event) =>
        event.name === "clones.changed" &&
        event.data.clones.some(
          (clone) => clone.id === first && clone.percent === 42 && clone.received === 629801,
        ),
    );
  await Promise.all([progress(one), progress(two)]);
  const snapshot = await two.client.call("clones.subscribe", {});
  expect(snapshot.clones.map((item) => item.id)).toEqual([second, first]);
  expect(snapshot.clones[1]?.parent).toBe(folder);
  const journal = read(records());
  expect(JSON.parse(journal)).toHaveLength(2);
  expect(journal).not.toContain("private.git");
  expect(lstatSync(records()).mode & 0o777).toBe(0o600);
  expect(lstatSync(temporary(first)).mode & 0o777).toBe(0o700);
  expect((await refusal(two.client.call("projects.clone", source("third")))).code).toBe(
    "too_many_clones",
  );
  one.close();
  await two.client.call("clones.cancel", { clone: first });
  expect(await ended(two, first)).toMatchObject({ state: "cancelled", code: null });
  expect(existsSync("/proc/" + pid)).toBe(false);
  expect(existsSync(temporary(first))).toBe(false);
  for (const clone of [first, randomUUID()])
    expect(await two.client.call("clones.cancel", { clone })).toEqual({});
  const other = join(folder, "other");
  mkdirSync(other);
  const before = lstatSync(other);
  await release(second);
  expect(await ended(two, second)).toMatchObject({ state: "failed", code: "already_exists" });
  expect(lstatSync(other).ino).toBe(before.ino);
  expect(readdirSync(other)).toEqual([]);
  expect(read(records())).toBe("[]");
});

test("filling the project list before checkout leaves the complete clone in place", async () => {
  const client = await subscribe(scripted(hold), "few-projects");
  const { clone } = await client.client.call("projects.clone", source());
  await held(clone);
  for (const path of [root, home, folder]) await client.client.call("projects.add", { path });
  await release(clone);
  expect(await ended(client, clone)).toMatchObject({
    state: "failed",
    code: "too_many_projects",
    message: expect.stringContaining("complete clone remains"),
  });
  expect(read(join(folder, "copy/done"))).toBe("complete\n");
  expect(existsSync(temporary(clone))).toBe(false);
});

test.each(["stop", "crash"])(
  "%s during a held clone leaves no process or partial checkout after restart",
  async (mode) => {
    const env = scripted(hold);
    const server = await start("sessions", env);
    const client = await connect();
    const { clone } = await client.client.call("projects.clone", source());
    const pid = await held(clone);
    expect(existsSync(join(dataDir, "agents", String(pid)))).toBe(true);
    if (mode === "stop") {
      await stop(server);
      expect(existsSync(temporary(clone))).toBe(false);
      expect(existsSync("/proc/" + pid)).toBe(false);
    } else {
      server.child.kill("SIGKILL");
      await withTimeout(server.exited, 10000, "crash");
      expect(existsSync(temporary(clone))).toBe(true);
      expect(existsSync("/proc/" + pid)).toBe(true);
    }
    const next = await start("sessions", env);
    if (mode === "crash") {
      expect(next.stderr().indexOf("Ended the agent process group " + pid)).toBeGreaterThanOrEqual(
        0,
      );
      expect(next.stderr().indexOf("Ended the agent process group " + pid)).toBeLessThan(
        next.stderr().indexOf("Listening on"),
      );
    }
    expect(existsSync("/proc/" + pid)).toBe(false);
    expect(readdirSync(folder)).toEqual([]);
    expect(read(records())).toBe("[]");
    expect((await (await connect()).client.call("clones.subscribe", {})).clones).toEqual([]);
    await stop(next);
  },
);

const gib = 1024 ** 3;
function harness(runGit: RunGit, freeSpace: () => Promise<number | undefined> = async () => gib) {
  mkdirSync(dataDir, { recursive: true });
  const clock = new TestClock();
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const logs: string[] = [];
  const projects = new Projects({
    db,
    directory: new Directory(),
    log: (line) => logs.push(line),
    limit: 3,
    defaultTrust: () => "ask",
  });
  const folders = new Folders({ dataDir, home, projectAt: (path) => projects.at(path)?.id, clock });
  const processes = new MemoryProcesses();
  const clones = new Clones({
    dataDir,
    projects,
    folders,
    clock,
    processes,
    freeSpace,
    runGit,
    log: (line) => logs.push(line),
  });
  const updates: Clone[][] = [];
  clones.subscribe((list) => updates.push(list));
  async function finish(id: string): Promise<Clone> {
    const result = () => clones.list().find((item) => item.id === id && item.state !== "running");
    if (result()) return result()!;
    return withTimeout(
      new Promise<Clone>((resolve) => {
        const off = clones.subscribe(() => {
          if (result()) {
            off();
            resolve(result()!);
          }
        });
      }),
      5000,
      "clone settlement",
    );
  }
  return { clones, clock, logs, updates, finish, processes, folders };
}

function pendingGit() {
  let resolve!: (cmd: GitCommand) => void;
  const started = new Promise<GitCommand>((start) => (resolve = start));
  const run: RunGit = (command) =>
    new Promise((_, reject) => {
      resolve(command);
      command.signal!.addEventListener("abort", () => reject(command.signal!.reason), {
        once: true,
      });
    });
  return { run, started };
}

test("a bounded parser coalesces each clone's latest progress, retaining bytes and ignoring unknown lines", async () => {
  const { run, started } = pendingGit();
  const { clones, updates, clock } = harness(run);
  const { clone } = await clones.start(source());
  const command = await started;
  const send = command.clone!.onStderr;
  expect(command).toMatchObject({
    cwd: folder,
    timeLimitMs: 3600000,
    startedAt: clock.now(),
    maxStdout: 0,
    overflow: "drop",
  });
  send("not progress\rremote: Enumerat");
  clock.advance(250);
  expect(updates).toHaveLength(1);
  send("ing objects: 45, done.  \n");
  clock.advance(250);
  expect(clones.list()[0]).toMatchObject({ phase: "counting", percent: null, received: null });
  for (const [line, phase, value, received] of [
    ["remote: Counting objects:  10% (31/302)", "counting", 10, null],
    ["Compressing objects: 100%", "compressing", 100, null],
    ["Receiv" + "ing objects: 12% (3/25), 615.04 KiB | 1 KiB/s", "receiving", 12, 629801],
    ["Receiving objects: 23% (3/25), 1.25 MiB |", "receiving", 23, 1310720],
    ["Receiving objects: 24% (3/25), 99999999 PiB |", "receiving", 24, 1310720],
    ["Receiving objects: 25% (3/25), 37 bytes |", "receiving", 25, 37],
    ["Receiving objects: 26% " + "🐋".repeat(10000) + ", 7 GiB |", "receiving", 26, 37],
    ["Resolving deltas: 101%", "resolving", null, 37],
    ["Updating files: 99%", "checking-out", 99, 37],
  ] as const) {
    const before = updates.length;
    send("Counting objects: 40%\r".repeat(20));
    send(line.slice(0, 7));
    send(line.slice(7) + "   \r\nignored\r");
    clock.advance(249);
    expect(updates).toHaveLength(before);
    clock.advance(1);
    expect(updates).toHaveLength(before + 1);
    expect(updates.at(-1)?.[0]).toMatchObject({ phase, percent: value, received });
  }
  send("Receiving objects: 55%\r");
  await clones.cancel(clone);
  expect(updates.at(-1)?.[0]).toMatchObject({ state: "cancelled", percent: 55 });
  expect(clock.pending).toBe(0);
});

test.each([undefined, gib - 1])(
  "an initial disk check of %s starts no Git process",
  async (value) => {
    const run = vi.fn<RunGit>();
    const { clones, finish, clock } = harness(run, async () => value);
    const result = await finish((await clones.start(source())).clone);
    expect(result).toMatchObject({
      state: "failed",
      code: value === undefined ? "failed" : "no_space",
    });
    expect(run).not.toHaveBeenCalled();
    expect(clock.pending).toBe(0);
    expect(readdirSync(folder)).toEqual([]);
  },
);

test("a disk check runs every five seconds and the first cause wins over cancel", async () => {
  const { run, started } = pendingGit();
  const space = vi
    .fn()
    .mockResolvedValueOnce(gib + 1)
    .mockResolvedValueOnce(gib)
    .mockResolvedValueOnce(gib - 1);
  const { clones, clock, finish } = harness(run, space);
  const { clone } = await clones.start(source());
  const command = await started;
  clock.advance(4999);
  expect(space).toHaveBeenCalledTimes(1);
  clock.advance(1);
  await vi.waitFor(() => expect(clock.pending).toBe(2));
  expect(space).toHaveBeenCalledTimes(2);
  expect(command.signal?.aborted).toBe(false);
  clock.advance(5000);
  await vi.waitFor(() => expect(command.signal?.aborted).toBe(true));
  await clones.cancel(clone);
  expect(await finish(clone)).toMatchObject({
    code: "no_space",
    message: "The disk is almost full, so the clone was stopped.",
  });
  expect(clock.pending).toBe(0);
  expect(readdirSync(folder)).toEqual([]);
});

test.each([true, false])(
  "cancel and the one-hour deadline keep the first reason (deadline first %s)",
  async (first) => {
    const { run, started } = pendingGit();
    const { clones, clock, finish } = harness(run);
    const { clone } = await clones.start(source());
    const command = await started;
    clock.advance(3599999);
    expect(command.signal?.aborted).toBe(false);
    if (first) clock.advance(1);
    const cancel = clones.cancel(clone);
    if (!first) clock.advance(1);
    await cancel;
    expect(await finish(clone)).toMatchObject(
      first
        ? {
            state: "failed",
            code: "timed_out",
            message: "The clone did not finish within 60 minutes and was stopped.",
          }
        : { state: "cancelled", code: null },
    );
    expect(clock.pending).toBe(0);
    expect(readdirSync(folder)).toEqual([]);
  },
);

test("a queued clone can be cancelled and a full shared runner reports git_busy", async () => {
  const controller = new AbortController();
  const run = gitRunner({ environment: () => new Promise(() => {}), clock: new TestClock() });
  const waiting = () =>
    run({
      cwd: folder,
      startedAt: new TestClock().now(),
      timeLimitMs: 60000,
      args: ["status"],
      signal: controller.signal,
      maxStdout: 0,
      overflow: "drop",
    }).catch((error: unknown) => error);
  const others = Array.from({ length: 8 }, waiting);
  const queued = vi.fn(run);
  const { clones, finish } = harness(queued);
  try {
    const { clone } = await clones.start(source());
    await vi.waitFor(() => expect(queued).toHaveBeenCalledTimes(1));
    others.push(...Array.from({ length: 63 }, waiting));
    expect(await waiting()).toMatchObject({ code: "git_busy" });
    await clones.cancel(clone);
    expect(await finish(clone)).toMatchObject({ state: "cancelled" });
    others.push(waiting());
    expect(await finish((await clones.start(source("busy"))).clone)).toMatchObject({
      code: "git_busy",
      message: gitBusyMessage,
    });
    expect(readdirSync(folder)).toEqual([]);
  } finally {
    controller.abort();
    await Promise.all(others);
  }
});

test("every English failure uses plain advice, the fallback hides paths and the ninth result evicts the oldest", async () => {
  let stderr = "";
  const { clones, logs, finish } = harness(async (cmd) => ({
    code: 1,
    stdout: Buffer.alloc(0),
    cut: false,
    stderr: stderr + " " + cmd.args.at(-1),
  }));
  const ids: string[] = [];
  for (const [line, code, part] of [
    ...authenticationPhrases.map(
      ([line, type]) =>
        [
          line,
          "authentication_failed",
          type === "host-key" ? "terminal to check" : "credential helper",
        ] as const,
    ),
    ...[
      "Repository not found",
      "does not appear to be a git repository",
      "HTTP 404",
      "returned error: 404",
    ].map((line) => [line, "not_found", "no repository"] as const),
    ...[
      "Could not resolve host",
      "Connection refused",
      "Connection timed out",
      "Network is unreachable",
    ].map((line) => [line, "network_failed", "reach example.test"] as const),
    ...["fetch.fsckObjects", "transfer.fsckObjects", "fsck error"].map(
      (line) => [line, "git_failed", "damaged objects"] as const,
    ),
    ["fatal: refused " + remote + " /repos/private.git " + folder, "git_failed", "refused"],
  ] as const) {
    stderr = line;
    const { clone } = await clones.start(source());
    ids.unshift(clone);
    const item = await finish(clone);
    expect(item).toMatchObject({ state: "failed", code, message: expect.stringContaining(part) });
    expect(item.message).not.toMatch(/private|git@example|whaleshark-clone/);
    expect(item.message).not.toContain(folder);
  }
  expect(clones.list().map((item) => item.id)).toEqual(ids.slice(0, 8));
  expect(logs).toHaveLength(ids.length * 2);
  expect(logs.join(" ")).not.toMatch(/private|refused|git@example/);
});

test("an unavailable Git and a runner timeout keep their own diagnoses", async () => {
  for (const version of [undefined, "2.33.9"]) {
    const env = testGitEnvironment(root);
    const bin = join(root, "bin" + String(version));
    mkdirSync(bin);
    if (version) writeGitWrapper(bin, env, "", "echo 'git version " + version + "'");
    const run = gitRunner({
      environment: async () => ({ ...env, PATH: bin }),
      clock: new TestClock(),
    });
    const { clones, finish } = harness(run);
    expect(await finish((await clones.start(source())).clone)).toMatchObject({
      code: "git_unavailable",
      message: expect.stringContaining(version ?? "not installed"),
    });
  }
  const { clones, finish } = harness(async () => {
    throw new MethodError("timed_out", "runner deadline");
  });
  expect(await finish((await clones.start(source())).clone)).toMatchObject({
    code: "timed_out",
    message: expect.stringContaining("60 minutes"),
  });
});

test("the folder queue and its ten seconds include clone checks", async () => {
  const run = vi.fn<RunGit>();
  const { clones, clock, folders } = harness(run);
  const pending = Array.from({ length: 8 }, () => folders.checkProjectFolder(folder));
  const request = clones.start(source());
  expect(folders.running).toBe(8);
  expect(folders.waiting).toBe(1);
  clock.advance(10000);
  const results = await Promise.allSettled([...pending, request]);
  expect(results.at(-1)).toMatchObject({ status: "rejected", reason: { code: "timed_out" } });
  expect(folders.waiting).toBe(0);
  expect(run).not.toHaveBeenCalled();
});

test("an unwritable cleanup record prevents Git and leaves the invalid data alone", async () => {
  const run = vi.fn<RunGit>();
  const { clones, finish } = harness(run);
  mkdirSync(records());
  expect(await finish((await clones.start(source())).clone)).toMatchObject({
    state: "failed",
    code: "failed",
  });
  expect(run).not.toHaveBeenCalled();
  expect(readdirSync(folder)).toEqual([]);
  expect(lstatSync(records()).isDirectory()).toBe(true);
});

test.each(["directory", "link", "parent"])(
  "a replaced %s survives cancellation and recovery, the original can be cleaned later",
  async (kind) => {
    const { run, started } = pendingGit();
    const { clones } = harness(run);
    const { clone } = await clones.start(source());
    await started;
    const path = kind === "parent" ? folder : temporary(clone);
    const original = join(root, "original");
    renameSync(path, original);
    if (kind === "link") symlinkSync(original, path);
    else mkdirSync(path);
    write(path, "keep", "safe");
    await clones.cancel(clone);
    const journal = read(records());
    expect(journal).toContain(clone);
    await recoverClones(dataDir);
    expect(read(join(path, "keep"))).toBe("safe");
    expect(read(records())).toBe(journal);
    rmSync(path, { recursive: true });
    renameSync(original, path);
    write(folder, "copy/complete", "safe");
    symlinkSync(join(folder, "copy"), join(temporary(clone), "indirect"));
    await recoverClones(dataDir);
    expect(read(join(folder, "copy/complete"))).toBe("safe");
    expect(existsSync(temporary(clone))).toBe(false);
    expect(read(records())).toBe("[]");
  },
);

test("a replaced parent prevents publication even after Git succeeds", async () => {
  const { clones, finish } = harness(async (cmd) => {
    mkdirSync(cmd.args.at(-1)!);
    renameSync(folder, join(root, "moved"));
    mkdirSync(folder);
    write(folder, "copy/safe", "safe");
    return { code: 0, cut: false, stdout: Buffer.alloc(0), stderr: "" };
  });
  const { clone } = await clones.start(source());
  expect(await finish(clone)).toMatchObject({ state: "failed" });
  expect(read(join(folder, "copy/safe"))).toBe("safe");
  expect(read(records())).toContain(clone);
});

test("recovery bounds and validates the whole journal and never follows a record link", async () => {
  const { run, started } = pendingGit();
  const { clones } = harness(run);
  const { clone } = await clones.start(source());
  await started;
  const journal = read(records());
  const [record] = JSON.parse(journal);
  const saved = join(root, "saved");
  renameSync(temporary(clone), saved);
  await clones.cancel(clone);
  renameSync(saved, temporary(clone));
  const target = join(root, "target");
  writeFileSync(target, journal);
  rmSync(records());
  symlinkSync(target, records());
  const bad = () => readdirSync(dataDir).filter((name) => name.startsWith("clones.json.bad-"));
  await recoverClones(dataDir);
  expect(read(target)).toBe(journal);
  expect(bad()).toHaveLength(1);
  for (const invalid of [
    "{",
    journal.padEnd(65537),
    JSON.stringify([record, record, record]),
    JSON.stringify([{ ...record, id: "../copy" }]),
    JSON.stringify([{ ...record, name: "copy" }]),
    JSON.stringify([{ parent: folder, id: clone }]),
  ]) {
    writeFileSync(records(), invalid);
    await recoverClones(dataDir);
    expect(bad()).toHaveLength(1);
    expect(read(join(dataDir, bad()[0]!))).toBe(invalid);
    expect(existsSync(temporary(clone))).toBe(true);
  }
  writeFileSync(records(), journal.padEnd(65536));
  await recoverClones(dataDir);
  expect(existsSync(temporary(clone))).toBe(false);
  expect(read(records())).toBe("[]");
});

test.each(["🐋", '"'])(
  "ten clones at the %s bounds fit both messages, and future fields are ignored",
  (char) => {
    const max = Number.MAX_SAFE_INTEGER;
    const clones = Array.from({ length: 10 }, (_, index) => {
      const common = {
        id: randomUUID(),
        url: "host:" + char.repeat(2043),
        parent: "/" + char.repeat(4095),
        name: '"'.repeat(255),
        phase: "checking-out",
        percent: 100,
        received: max,
        startedAt: max,
        project: null,
      };
      return index < 2
        ? { ...common, state: "running", endedAt: null, code: null, message: null }
        : {
            ...common,
            state: "failed",
            endedAt: max,
            code: "authentication_failed",
            message: char.repeat(500),
          };
    });
    const data = { clones };
    for (const schema of [methods["clones.subscribe"].result, events["clones.changed"].data]) {
      expect(
        schema.parse({ clones: clones.map((item) => ({ ...item, extra: true })), extra: true }),
      ).toEqual(data);
      expect(schema.safeParse({ clones: [...clones, clones[0]] }).success).toBe(false);
      for (const change of [
        { percent: 101 },
        { received: -1 },
        { endedAt: 1 },
        { project: "x" },
        { code: "failed" },
        { message: "error" },
        { url: "file:///tmp" },
        { id: "invalid" },
      ]) {
        expect(schema.safeParse({ clones: [{ ...clones[0], ...change }] }).success).toBe(false);
      }
    }
    expect(encodeMessage({ type: "reply", id: max, result: data }).byteLength).toBeLessThan(
      512 * 1024,
    );
    expect(encodeMessage({ type: "event", name: "clones.changed", data }).byteLength).toBeLessThan(
      512 * 1024,
    );
  },
);

test("cancel can interrupt an initial disk check without starting Git", async () => {
  const space = vi.fn(() => new Promise<number>(() => {}));
  const run = vi.fn<RunGit>();
  const { clones, clock } = harness(run, space);
  const { clone } = await clones.start(source());
  await vi.waitFor(() => expect(space).toHaveBeenCalled());
  await clones.cancel(clone);
  expect(clones.list()[0]?.state).toBe("cancelled");
  expect(run).not.toHaveBeenCalled();
  expect(clock.pending).toBe(0);
});

test("after publication a cancel finishes the add", async () => {
  const { clones, folders, finish } = harness(async (command) => {
    mkdirSync(command.args.at(-1)!);
    return { code: 0, cut: false, stdout: Buffer.alloc(0), stderr: "" };
  });
  const check = folders.checkProjectFolder.bind(folders);
  let cancellation: Promise<unknown> | undefined;
  vi.spyOn(folders, "checkProjectFolder").mockImplementation(async (path) => {
    cancellation = clones.cancel(clones.list()[0]!.id);
    return check(path);
  });
  const { clone } = await clones.start(source());
  expect(await finish(clone)).toMatchObject({ state: "done" });
  await cancellation;
  expect(existsSync(join(folder, "copy"))).toBe(true);
});

test("a stand-in SSH command refuses an unknown key without a terminal or askpass", async () => {
  const env = localSource(true);
  writeFileSync(
    env.GIT_SSH_COMMAND,
    `#!/bin/sh
if [ -t 0 ] || [ -t 1 ] || [ -t 2 ] || [ "$SSH_ASKPASS_REQUIRE" != never ] || [ -n "$SSH_ASKPASS" ]; then
  echo prompted > "$HOME/prompt"
else
  echo 'Host key verification failed' >&2
fi
exit 1`,
  );
  const client = await subscribe({ ...env, SSH_ASKPASS: "ask" });
  const { clone } = await client.client.call("projects.clone", source());
  expect(await ended(client, clone)).toMatchObject({
    code: "authentication_failed",
    message: expect.stringContaining("terminal to check"),
  });
  expect(existsSync(join(home, "prompt"))).toBe(false);
});

test("the trust default is read only when the clone is added", async () => {
  const client = await subscribe(scripted(hold));
  const { clone } = await client.client.call("projects.clone", source());
  await held(clone);
  await client.client.call("settings.update", { defaultProjectTrust: "untrusted" });
  await release(clone);
  const result = await ended(client, clone);
  expect(result.state).toBe("done");
  expect(
    client.events.some(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(
          (entity) =>
            entity.kind === "project" &&
            entity.id === result.project &&
            !("removed" in entity.data) &&
            entity.data.trust === "untrusted",
        ),
    ),
  ).toBe(true);
});

test("a second clone cannot use a staging directory or a descendant through any spelling", async () => {
  const { run, started } = pendingGit();
  const git = vi.fn(run);
  const { clones } = harness(git);
  const { clone } = await clones.start(source());
  try {
    await started;
    const stage = temporary(clone);
    const alias = join(root, "alias");
    symlinkSync(join(stage, "template"), alias);
    for (const parent of [
      stage,
      join(stage, "template"),
      alias,
      alias + "/..",
      stage + "/template/../template",
    ]) {
      await expect(clones.start({ ...source("inner"), parent })).rejects.toMatchObject({
        code: "not_allowed",
      });
    }
    expect(git).toHaveBeenCalledTimes(1);
  } finally {
    await clones.stop();
  }
  expect(readdirSync(folder)).toEqual([]);
});

test("a destination cannot take a staging name, but a similar name remains available", async () => {
  const { clones, finish } = harness(async (cmd) => {
    mkdirSync(cmd.args.at(-1)!);
    return { code: 0, cut: false, stdout: Buffer.alloc(0), stderr: "" };
  });
  const stage = ".whaleshark-clone-" + randomUUID();
  await expect(clones.start(source(stage))).rejects.toMatchObject({ code: "not_allowed" });
  const result = await finish((await clones.start(source(stage + "-copy"))).clone);
  expect(result.state).toBe("done");
});

test("two overlapping jobs publish only four running percentages in a second, even while adding a project", async () => {
  const other = pendingGit();
  const { clones, folders, clock, updates, finish } = harness(async (command) => {
    if (command.args.at(-2) !== remote) return other.run(command);
    mkdirSync(command.args.at(-1)!);
    const send = command.clone!.onStderr;
    for (let percent = 1; percent <= 4; percent++) {
      send("Receiving objects: " + percent + "%\r");
      clock.advance(250);
    }
    send("Receiving objects: 5%\r");
    return { code: 0, cut: false, stdout: Buffer.alloc(0), stderr: "" };
  });
  const check = folders.checkProjectFolder.bind(folders);
  vi.spyOn(folders, "checkProjectFolder").mockImplementation(async (path) => {
    const second = await clones.start(source("other", "host:repo"));
    await other.started;
    await clones.cancel(second.clone);
    return check(path);
  });
  const { clone } = await clones.start(source());
  const result = await finish(clone);
  expect(
    updates.some((list) => list.length === 2 && list.every((item) => item.state === "running")),
  ).toBe(true);
  const percentages = updates.flatMap((list) =>
    list
      .filter((item) => item.id === clone && item.state === "running" && item.percent !== null)
      .map((item) => item.percent),
  );
  expect([...new Set(percentages)]).toEqual([1, 2, 3, 4]);
  expect(result).toMatchObject({ state: "done", percent: 5 });
});

test.each(["e", "file", "exp", "e%20x", "tmp", "repo", "remote", "r[1]+"])(
  "the path %s is hidden without changing the words in a Git error",
  async (path) => {
    const url = "https://example.test/" + path;
    const { clones, finish } = harness(async (cmd) => ({
      code: 1,
      stdout: Buffer.alloc(0),
      cut: false,
      stderr: `fatal: certificate expired for '${url}' at '/${path}' '${decodeURIComponent(path)}' in ${cmd.args.at(-1)}`,
    }));
    const item = await finish((await clones.start(source("copy", url))).clone);
    expect(item.message).toBe(
      "fatal: certificate expired for 'the remote' at 'the file' 'the file' in the folder",
    );
  },
);

test("recovery checks the recorded birth time even when device and inode match", async () => {
  const { run, started } = pendingGit();
  const { clones } = harness(run);
  const { clone } = await clones.start(source());
  await started;
  const journal = read(records());
  const [record] = JSON.parse(journal);
  const moved = join(root, "moved");
  renameSync(temporary(clone), moved);
  await clones.cancel(clone);
  renameSync(moved, temporary(clone));
  record.temporary.birth = String(BigInt(record.temporary.birth) + 1n);
  writeFileSync(records(), JSON.stringify([record]));
  await recoverClones(dataDir);
  expect(existsSync(temporary(clone))).toBe(true);
  expect(read(records())).toContain(clone);
  writeFileSync(records(), journal);
  await recoverClones(dataDir);
  expect(existsSync(temporary(clone))).toBe(false);
});

test("cancel after Git succeeds but before the move leaves no destination", async () => {
  const { clones, finish } = harness(async (cmd) => {
    mkdirSync(cmd.args.at(-1)!);
    void clones.cancel(clones.list()[0]!.id);
    return { code: 0, cut: false, stdout: Buffer.alloc(0), stderr: "" };
  });
  const { clone } = await clones.start(source());
  expect(await finish(clone)).toMatchObject({ state: "cancelled" });
  expect(readdirSync(folder)).toEqual([]);
});

test("a replacement after the move is never added and the message locates the checkout", async () => {
  const { clones, folders, finish, logs } = harness(async (cmd) => {
    write(cmd.args.at(-1)!, "content", "checkout");
    return { code: 0, cut: false, stdout: Buffer.alloc(0), stderr: "" };
  });
  const moved = join(root, "moved");
  const check = folders.checkProjectFolder.bind(folders);
  vi.spyOn(folders, "checkProjectFolder").mockImplementation(async (path) => {
    renameSync(path, moved);
    write(path, "content", "replacement");
    return check(path);
  });
  const result = await finish((await clones.start(source())).clone);
  expect(result).toMatchObject({ state: "failed", code: "failed", project: null });
  expect(logs.join(" ")).not.toContain("Added the project");
  expect(read(join(moved, "content"))).toBe("checkout");
  expect(read(join(folder, "copy/content"))).toBe("replacement");
  expect(result.message).toContain(moved);
  expect(result.message).not.toContain("remains in the requested folder");
});

test("an invalid record directory is preserved as the sole quarantine when the next file is bad", async () => {
  write(dataDir, "clones.json/keep", "safe");
  await recoverClones(dataDir);
  writeFileSync(records(), "{");
  await recoverClones(dataDir);
  const bad = readdirSync(dataDir).filter((entry) => entry.startsWith("clones.json.bad-"));
  expect(bad).toHaveLength(1);
  expect(read(join(dataDir, bad[0]!, "keep"))).toBe("safe");
  expect(existsSync(records())).toBe(false);
});

test("a one-letter remote helper gets the transport explanation", () => {
  expect(cloneAddress("a::repo")).toEqual({ error: expect.stringContaining("helpers") });
});

test("a removed checkout has no confirmed location", async () => {
  const { clones, folders, finish } = harness(async (cmd) => {
    mkdirSync(cmd.args.at(-1)!);
    return { code: 0, cut: false, stdout: Buffer.alloc(0), stderr: "" };
  });
  const check = folders.checkProjectFolder.bind(folders);
  vi.spyOn(folders, "checkProjectFolder").mockImplementation(async (path) => {
    rmSync(path, { recursive: true });
    return check(path);
  });
  const result = await finish((await clones.start(source())).clone);
  expect(result).toMatchObject({
    state: "failed",
    code: "not_found",
    message: expect.stringContaining("could not be confirmed"),
  });
});
