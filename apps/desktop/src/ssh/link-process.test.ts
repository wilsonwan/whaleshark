import { spawn as nodeSpawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { helloTimeoutMs, ServerConnection } from "../server-connection";
import { AskpassServer, type Prompt } from "./askpass-server";
import { MachineRegistry } from "./machines";
import { MachineStore } from "./store";
import { sshCarrier } from "./carrier";
import { remoteCommand, sshArguments, sshSpawnOptions } from "./command";
import { sshLinks, type SshLinks } from "./link";
import {
  setStandIn,
  standInCalls,
  standInLinks,
  standInReady,
  writeServerShim,
  writeStandInSsh,
} from "./stand-in";
import {
  directClient,
  entry,
  helper,
  isAlive,
  processesWith,
  serverMain,
  startServer,
  trackedSpawn,
  temporaryFolder,
  until,
  untilState,
  type ServerProcess,
} from "./test-support";

vi.setConfig({ testTimeout: 60_000 });

let root: string;
let removeRoot: () => Promise<void>;
let bin: string;
let home: string;
let dataDir: string;
let env: NodeJS.ProcessEnv;
let server: ServerProcess | undefined;
const connections: ServerConnection[] = [];
const log: string[] = [];
const processes = trackedSpawn();

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  bin = writeStandInSsh(join(root, "bin"));
  home = join(root, "home");
  dataDir = join(home, ".whaleshark");
  mkdirSync(dataDir, { recursive: true });
  const run = join(root, "run");
  mkdirSync(run, { mode: 0o700 });
  setStandIn(bin, { home });
  writeServerShim(home, { main: serverMain, dataDir });
  env = {
    PATH: `${bin}:${process.env.PATH}`,
    XDG_RUNTIME_DIR: run,
    SSH_ASKPASS: "/nonexistent/askpass",
    DISPLAY: ":99",
    WAYLAND_DISPLAY: "wayland-0",
    SSH_ASKPASS_PROMPT: "confirm",
    WHALESHARK_ASKPASS_SOCKET: "inherited",
    WHALESHARK_ASKPASS_TOKEN: "inherited",
    HOME: home,
  };
  log.length = 0;
});

afterEach(async () => {
  for (const connection of connections.splice(0)) connection.close();
  await server?.stop();
  server = undefined;
  processes.killAll();
  await until(() => processesWith(root).length === 0, "every process of the test to end");
  await removeRoot();
});

function onlyLink(folder: string): number {
  const [call, ...rest] = standInLinks(folder);
  if (!call || rest.length > 0) throw new Error("Expected exactly one link");
  return call.pid;
}

function link(nextConnection?: () => number): { links: SshLinks; connection: ServerConnection } {
  const links = sshLinks({
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    env,
    spawn: processes.spawn,
    log: (line) => log.push(line),
    random: () => 1,
    nextConnection,
  });
  const connection = links.connect({
    id: entry.id,
    socket: "ssh://box",
    entry: () => entry,
  });
  connections.push(connection);
  return { links, connection };
}

describe("a link over the stand-in ssh to a real server", () => {
  test("connects, says hello and answers a request, with the arguments and environment of the issue", async () => {
    server = await startServer(dataDir, home);
    const { connection } = link();
    connection.start();
    const state = await untilState(connection, (s) => s.state === "connected", "connected");
    expect(state).toMatchObject({ machine: entry.id, socket: "ssh://box", connection: 1 });
    const outcome = await connection.request("ping", {});
    expect(outcome).toEqual({ outcome: "result", connection: 1, machine: entry.id, result: {} });

    const [call] = standInLinks(bin);
    const control = join(env.XDG_RUNTIME_DIR!, "whaleshark-app", `${entry.id}.ctl`);
    const expected = sshArguments(entry, control);
    expect(call?.args).toEqual((expected as { args: string[] }).args);
    expect(call?.args.at(-1)).toBe(remoteCommand);
    expect(call?.env).toEqual({
      SSH_ASKPASS: null,
      SSH_ASKPASS_REQUIRE: "never",
      DISPLAY: null,
      WAYLAND_DISPLAY: null,
      SSH_ASKPASS_PROMPT: null,
      WHALESHARK_ASKPASS_SOCKET: null,
      SSH_AUTH_SOCK: null,
      XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR,
    });
    expect(log.filter((line) => line.startsWith("SSH "))).toEqual([]);
  });

  test("takes its connection's number from the app's counter", async () => {
    server = await startServer(dataDir, home);
    const { connection } = link(() => 41);
    connection.start();
    const state = await untilState(connection, (s) => s.state === "connected", "connected");
    expect(state).toMatchObject({ connection: 41 });
  });

  test("a server there that sends no hello gives the machine's own message", async () => {
    const program = join(home, ".local/share/whaleshark/server/current/node");
    writeFileSync(
      program,
      `#!/bin/sh\necho "WHALESHARK-ATTACH 1 ok"\nhead -c 1 > "$HOME/greeted"\nexec cat > /dev/null\n`,
    );
    const greeted = join(home, "greeted");
    const { connection } = link();
    connection.start();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      connection.restart("ssh://box");
      await until(() => existsSync(greeted) && statSync(greeted).size === 1, "the app's hello");
      await vi.advanceTimersByTimeAsync(helloTimeoutMs);
      expect(connection.state).toMatchObject({
        state: "unavailable",
        message: "Build box did not answer within 30 seconds",
      });
      expect(log.filter((line) => line.startsWith("SSH "))).toEqual([]);
    } finally {
      connection.close();
      vi.useRealTimers();
    }
  });

  test("runs ssh in its own process group and session, with no controlling terminal", async () => {
    server = await startServer(dataDir, home);
    const { connection } = link();
    connection.start();
    await untilState(connection, (s) => s.state === "connected", "connected");
    const [call] = standInLinks(bin);
    expect(call).toBeDefined();
    if (process.platform === "linux") {
      expect(call?.ttyNr).toBe(0);
      expect(call?.pgrp).toBe(call?.pid);
      expect(call?.session).toBe(call?.pid);
    }
  });

  test("the private folder is made with mode 0700 and refused when it is wider", async () => {
    server = await startServer(dataDir, home);
    const { connection } = link();
    connection.start();
    await untilState(connection, (s) => s.state === "connected", "connected");
    const { statSync, chmodSync } = await import("node:fs");
    const folder = join(env.XDG_RUNTIME_DIR!, "whaleshark-app");
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    connection.stop();
    chmodSync(folder, 0o755);
    connection.start();
    const state = await untilState(
      connection,
      (s) => s.state === "unavailable" && s.message !== "Not connected.",
      "refusal",
    );
    expect(state).toMatchObject({ message: expect.stringContaining(folder) });
    expect(standInLinks(bin)).toHaveLength(1);
  });

  test("the server restarting ends the link, and it comes back by itself", async () => {
    server = await startServer(dataDir, home);
    const { connection } = link();
    connection.start();
    await untilState(connection, (s) => s.state === "connected", "connected");
    await server.stop();
    await untilState(connection, (s) => s.state === "not-running", "not-running");
    server = await startServer(dataDir, home);
    const again = await untilState(connection, (s) => s.state === "connected", "connected again");
    expect(again).toMatchObject({ connection: 2, machine: entry.id });
    expect(await connection.request("ping", {})).toMatchObject({
      outcome: "result",
      connection: 2,
    });
  });

  test("a machine with no server running says not-running, and one with none installed says so", async () => {
    const { connection } = link();
    connection.start();
    await untilState(connection, (s) => s.state === "not-running", "not-running");
    connection.stop();
    writeServerShim(home, { main: serverMain, dataDir, kind: "usage" });
    connection.start();
    await untilState(connection, (s) => s.state === "not-installed", "not-installed");
    expect(connection.state).toMatchObject({ state: "not-installed", reason: "old" });
    setStandIn(bin, { home, env: { HOME: join(root, "nowhere") } });
    connection.retry();
    await untilState(
      connection,
      (s) => s.state === "not-installed" && s.reason === "missing",
      "missing",
    );
  });

  test("a login script's output before the status line is discarded", async () => {
    server = await startServer(dataDir, home);
    setStandIn(bin, { home, stdout: "Welcome!\nLast login: today\n".repeat(50) });
    const { connection } = link();
    connection.start();
    await untilState(connection, (s) => s.state === "connected", "connected");
    expect(await connection.request("ping", {})).toMatchObject({ outcome: "result" });
  });

  test("ssh failures become states, and the log holds the classification and the exit code, never the text", async () => {
    const { connection } = link();
    setStandIn(bin, { stderr: "alice@box: Permission denied (publickey). hunter2\n", exit: 255 });
    connection.start();
    const state = await untilState(connection, (s) => s.state === "needs-person", "needs-person");
    expect(state).toMatchObject({
      reason: "auth",
      message: "alice@box: Permission denied (publickey). hunter2",
    });
    expect(log).toContain(`SSH ${entry.id}: auth (exit 255)`);
    expect(log.join("\n")).not.toContain("hunter2");
    await new Promise((resolve) => setImmediate(resolve));
    expect(standInLinks(bin)).toHaveLength(1);
    setStandIn(bin, { home });
    server = await startServer(dataDir, home);
    connection.retry();
    await untilState(connection, (s) => s.state === "connected", "connected");
    expect(standInLinks(bin)).toHaveLength(2);
  });

  test("with a timeline open, a dropped link catches up from the cursor on reconnect", async () => {
    server = await startServer(dataDir, home);
    const other = await directClient(dataDir);
    const project = (await other.client.call("projects.add", { path: home })).project.id;
    const session = (await other.client.call("sessions.start", { project, agent: "fake" })).session
      .id;
    const { connection } = link();
    connection.start();
    await untilState(connection, (s) => s.state === "connected", "connected");

    const directory = await connection.request("directory.subscribe", {});
    const timeline = await connection.request("timeline.subscribe", { session });
    if (directory.outcome !== "result" || timeline.outcome !== "result")
      throw new Error("no result");
    const directoryCursor = { epoch: directory.result.epoch, seq: directory.result.seq };
    const timelineCursor = { epoch: timeline.result.epoch, seq: timeline.result.seq };

    const [first] = standInLinks(bin);
    processes.childOf(first!.pid).kill("SIGKILL");
    await untilState(connection, (s) => s.state !== "connected" || s.connection !== 1, "the drop");
    await other.client.call("sessions.send", { session, text: "hello after the drop" });
    const added = await other.client.call("projects.rename", {
      id: project,
      name: "renamed while away",
    });
    expect(added).toBeDefined();

    const back = await untilState(
      connection,
      (s) => s.state === "connected" && s.connection === 2,
      "reconnected",
    );
    expect(back.machine).toBe(entry.id);
    const caughtUp = await connection.request("directory.subscribe", { cursor: directoryCursor });
    expect(caughtUp).toMatchObject({ outcome: "result", connection: 2, result: { reset: false } });
    if (caughtUp.outcome !== "result") throw new Error("no result");
    expect(JSON.stringify(caughtUp.result.entities)).toContain("renamed while away");
    const items = await connection.request("timeline.subscribe", {
      session,
      cursor: timelineCursor,
    });
    expect(items).toMatchObject({ outcome: "result", result: { reset: false } });
    if (items.outcome !== "result") throw new Error("no result");
    expect(JSON.stringify(items.result.items)).toContain("hello after the drop");
    other.close();
  });

  test("closing the connection ends the ssh, and the next attempt waits for it to be gone", async () => {
    server = await startServer(dataDir, home);
    const { connection } = link();
    connection.start();
    await untilState(connection, (s) => s.state === "connected", "connected");
    const pid = onlyLink(bin);
    connection.close();
    await until(() => !isAlive(pid), "ssh to end");
    await until(
      () => processesWith(`attach\u0000--data-dir\u0000${dataDir}`).length === 0,
      "attach to end",
    );
  });

  test("stop and start again never run two ssh at once for a machine", async () => {
    server = await startServer(dataDir, home);
    const { connection } = link();
    connection.start();
    await untilState(connection, (s) => s.state === "connected", "connected");
    for (let round = 0; round < 3; round++) {
      connection.stop();
      connection.start();
    }
    await untilState(connection, (s) => s.state === "connected", "connected again");
    const calls = standInLinks(bin);
    const alive = calls.filter((call) => isAlive(call.pid));
    expect(alive).toHaveLength(1);
  });
});

describe("ending ssh", () => {
  const openStuck = async () => {
    setStandIn(bin, { hang: true, ignoreTerm: true });
    const links = sshLinks({
      app: { name: "t", version: "0" },
      env,
      spawn: processes.spawn,
      log: () => {},
    });
    const open = sshCarrier({
      entry: () => entry,
      openssh: () => links.gate.current(),
      control: (id) => ({ ok: true, path: join(env.XDG_RUNTIME_DIR!, `${id}.ctl`) }),
      hint: async () => undefined,
      spawn: processes.spawn,
      env,
      log: () => {},
    });
    const carrier = open({ connected() {}, failed() {}, data() {}, closed() {} });
    await until(() => standInReady(bin).length === 1, "the ssh to be ready");
    return { carrier, pid: standInReady(bin)[0]! };
  };

  test("an ssh that ignores SIGTERM is killed 2 seconds later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { carrier, pid } = await openStuck();
      carrier.close();
      await vi.advanceTimersByTimeAsync(1999);
      expect(isAlive(pid)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await until(() => !isAlive(pid), "SIGKILL to end the ssh");
    } finally {
      vi.useRealTimers();
    }
  });

  test("an ssh that obeys SIGTERM ends at once, and is not killed after", async () => {
    setStandIn(bin, { hang: true });
    const links = sshLinks({
      app: { name: "t", version: "0" },
      env,
      spawn: processes.spawn,
      log: () => {},
    });
    const open = sshCarrier({
      entry: () => entry,
      openssh: () => links.gate.current(),
      control: (id) => ({ ok: true, path: join(env.XDG_RUNTIME_DIR!, `${id}.ctl`) }),
      hint: async () => undefined,
      spawn: processes.spawn,
      env,
      log: () => {},
    });
    const carrier = open({ connected() {}, failed() {}, data() {}, closed() {} });
    await until(() => standInReady(bin).length === 1, "the ssh to be ready");
    const pid = standInReady(bin)[0]!;
    carrier.close();
    await until(() => !isAlive(pid), "SIGTERM to end the ssh");
  });

  test("an ssh left by an app that was killed ends by itself once its input and output are gone", async () => {
    server = await startServer(dataDir, home);
    const control = join(env.XDG_RUNTIME_DIR!, "app.ctl");
    const result = sshArguments(entry, control);
    if (!result.ok) throw new Error(result.message);
    const options = sshSpawnOptions(env);
    const program = `
      const { spawn } = require("node:child_process");
      const options = ${JSON.stringify({ detached: options.detached, stdio: options.stdio, env: options.env })};
      const ssh = spawn("ssh", ${JSON.stringify(result.args)}, options);
      ssh.stdout.on("data", (chunk) => { if (String(chunk).includes("WHALESHARK-ATTACH 1 ok")) console.log("ready"); });
      ssh.stderr.on("data", () => {});
    `;
    const app = nodeSpawn(process.execPath, ["-e", program], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      app.stdout.on("data", (chunk: Buffer) => String(chunk).includes("ready") && resolve());
      app.once("exit", () => reject(new Error("The stand-in app ended early")));
    });
    const pid = onlyLink(bin);
    expect(isAlive(pid)).toBe(true);
    app.kill("SIGKILL");
    await until(() => !isAlive(pid), "the ssh to end after its app died");
    expect(standInCalls(bin).length).toBeGreaterThan(0);
  });
});

describe("signing in over a saved connection", () => {
  let prompts: AskpassServer;
  let registry: MachineRegistry;
  let visible: Prompt | null;
  const page = {
    show: (prompt: Prompt | null) => {
      visible = prompt;
    },
    open: vi.fn(),
  };
  const digest = (answer: string) =>
    createHash("sha256")
      .update(answer + "\n")
      .digest("hex");
  const tokens: string[] = [];
  const clean = {
    SSH_ASKPASS: null,
    SSH_ASKPASS_REQUIRE: "never",
    DISPLAY: null,
    WAYLAND_DISPLAY: null,
    SSH_ASKPASS_PROMPT: null,
    WHALESHARK_ASKPASS_SOCKET: null,
  };

  beforeEach(async () => {
    visible = null;
    tokens.length = 0;
    prompts = new AskpassServer();
    const links = sshLinks({
      app: { name: "test", version: "1" },
      env,
      prompts,
      log: (line) => log.push(line),
      spawn: ((
        program: string,
        args: string[],
        options: import("node:child_process").SpawnOptions,
      ) => {
        const token = options.env?.WHALESHARK_ASKPASS_TOKEN;
        if (token) {
          tokens.push(token);
          expect(args.some((arg) => arg.includes(token))).toBe(false);
        }
        return processes.spawn(program, args, options);
      }) as typeof nodeSpawn,
      random: () => 1,
    });
    expect(await prompts.listen(links.folder, process.execPath, helper)).toBe(true);
    prompts.attach(page);
    const store = new MachineStore(home);
    store.write({ machines: [{ ...entry, connectAtStart: false }] });
    registry = new MachineRegistry({
      store,
      ...links,
      local: new ServerConnection({
        app: { name: "test", version: "1" },
        socket: "local",
        openCarrier: () => ({ write() {}, unsentBytes: () => 0, close() {} }),
      }),
    });
    registry.start();
  });
  afterEach(() => {
    vi.useRealTimers();
    registry.close();
    prompts.close();
  });

  const state = () => registry.list()[1]!.state;
  const waitForQuestion = async (kind: Prompt["kind"]) => {
    await until(() => visible?.kind === kind, "the " + kind + " question");
    return visible!;
  };
  const answer = (prompt: Prompt, value: string) =>
    prompts.respond(page, "answer", prompt.machine, prompt.id, value);

  test("the helper handles trust, confirmation and secrets once, leaving none in storage, arguments or logs", async () => {
    const secret = randomBytes(18).toString("hex");
    const fingerprint =
      "SHA256:" + randomBytes(32).toString("base64url").replaceAll("-", "+").replaceAll("_", "/");
    const trust = `The authenticity of host '<b>jump</b>' can't be established.\nED25519 key fingerprint is ${fingerprint}.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? `;
    setStandIn(bin, {
      questions: [
        { prompt: trust, kind: "confirm", expectedHash: digest("yes") },
        { prompt: "Allow?", kind: "confirm", expectedHash: digest("") },
        { prompt: "Enter passphrase for key '/test/key':", expectedHash: digest(secret) },
        { prompt: "OTP:", expectedHash: digest("1234") },
        { prompt: "user's password: ", expectedHash: digest(secret) },
      ],
      stdout: "WHALESHARK-ATTACH 1 not-installed\n",
      hang: true,
    });
    registry.connect(entry.id);
    const host = await waitForQuestion("host-key");
    expect(host).toMatchObject({ fingerprint, keyType: "ED25519", text: trust, machine: entry.id });
    expect(host.id).toMatch(/^[a-f0-9]{32}$/);
    answer(host, "no");
    expect(visible).toBe(host);
    registry.choose(entry.id);
    registry.choose("local");
    await registry.retry(entry.id);
    expect(visible).toBe(host);
    answer(host, "yes");
    const confirm = await waitForQuestion("confirm");
    answer(host, "yes");
    answer(confirm, "yes");
    expect(visible).toBe(confirm);
    answer(confirm, "");
    answer(await waitForQuestion("passphrase"), secret);
    answer(await waitForQuestion("question"), "1234");
    const password = await waitForQuestion("password");
    for (const invalid of ["\0", "\r", "\n", "é".repeat(512), "\u0001".repeat(681), 42, {}]) {
      prompts.respond(page, "answer", password.machine, password.id, invalid);
      expect(visible).toBe(password);
    }
    answer(password, secret);
    await until(() => state().state === "not-installed", "ssh to receive every answer");
    expect(readFileSync(join(bin, "answers.jsonl"), "utf8")).toBe(
      '{"correct":true,"status":0}\n'.repeat(5),
    );
    expect(visible).toBeNull();
    expect(tokens.length).toBe(1);
    expect(/^[0-9a-f]{64}$/.test(tokens[0])).toBe(true);
    const calls = standInLinks(bin);
    expect(calls).toHaveLength(1);
    expect(calls[0].env).toEqual({
      SSH_ASKPASS: join(env.XDG_RUNTIME_DIR!, "whaleshark-app", "askpass"),
      SSH_ASKPASS_REQUIRE: "force",
      DISPLAY: null,
      WAYLAND_DISPLAY: "wayland-0",
      SSH_AUTH_SOCK: null,
      XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR,
      SSH_ASKPASS_PROMPT: null,
      WHALESHARK_ASKPASS_SOCKET: join(env.XDG_RUNTIME_DIR!, "whaleshark-app", "askpass.sock"),
    });
    expect(calls[0].hasToken).toBe(true);
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const bytes = readFileSync(join(file.parentPath, file.name));
      expect([secret, ...tokens].some((value) => bytes.includes(value))).toBe(false);
    }
    expect(
      [secret, ...tokens].some((value) =>
        [...log, ...calls[0].args].some((line) => line.includes(value)),
      ),
    ).toBe(false);
  });

  test.each(["disconnect", "remove", "route", "reload", "quit", "cancel", "deny"] as const)(
    "%s ends an open question",
    async (action) => {
      const deny = action === "deny";
      setStandIn(bin, {
        questions: [{ prompt: "password:", kind: deny ? "confirm" : undefined }],
        hang: true,
      });
      registry.connect(entry.id);
      const prompt = await waitForQuestion(deny ? "confirm" : "password");
      switch (action) {
        case "disconnect":
          registry.disconnect(entry.id);
          break;
        case "remove":
          registry.remove(entry.id);
          break;
        case "route":
          registry.save({ ...entry, host: "new.test" });
          break;
        case "reload":
          prompts.attach({ ...page });
          break;
        case "quit":
          registry.close();
          break;
        default:
          prompts.respond(page, "cancel", entry.id, prompt.id);
          expect(state()).toMatchObject({
            state: "needs-person",
            reason: "auth",
            message: "Cancelled",
          });
      }
      expect(visible).toBeNull();
      answer(prompt, "stale");
      if (action === "route") {
        const next = await waitForQuestion("password");
        expect(next.id).not.toBe(prompt.id);
        expect(new Set(tokens).size).toBe(2);
      }
      const answers = join(bin, "answers.jsonl");
      await until(
        () => existsSync(answers) && readFileSync(answers, "utf8").endsWith("\n"),
        "the cancelled helper's answer",
      );
      expect(readFileSync(answers, "utf8")).toContain('{"correct":true,"status":1}');
    },
  );

  test("the ninth question ends the attempt", async () => {
    setStandIn(bin, {
      questions: Array.from({ length: 9 }, () => ({ prompt: "Code?", expectedHash: digest("1") })),
      hang: true,
    });
    registry.connect(entry.id);
    for (let i = 0; i < 8; i++) answer(await waitForQuestion("question"), "1");
    await until(() => state().state === "needs-person", "the question limit");
    expect(state()).toMatchObject({
      reason: "auth",
      message: "Build box asked too many questions",
    });
    expect(visible).toBeNull();
  });

  test("a link dropped after a person attempt reconnects in batch mode", async () => {
    server = await startServer(dataDir, home);
    setStandIn(bin, { home, questions: [{ prompt: "Password:", expectedHash: digest("answer") }] });
    registry.connect(entry.id);
    answer(await waitForQuestion("password"), "answer");
    await until(() => state().state === "connected", "the initial connection");
    setStandIn(bin, { home });
    processes.childOf(onlyLink(bin)).kill("SIGTERM");
    await until(
      () => standInLinks(bin).length === 2 && state().state === "connected",
      "automatic reconnect",
    );
    const [, retry] = standInLinks(bin);
    expect(retry.env).toMatchObject(clean);
    expect(retry.hasToken).toBe(false);
    expect(retry.args).toContain("BatchMode=yes");
    expect(retry.args).toContain("StrictHostKeyChecking=yes");
  });

  test("a person can cancel a security key notification", async () => {
    setStandIn(bin, {
      questions: [{ prompt: "Confirm user presence for key test", kind: "none" }],
      hang: true,
    });
    registry.connect(entry.id);
    const prompt = await waitForQuestion("information");
    prompts.respond(page, "cancel", prompt.machine, prompt.id);
    expect(state()).toMatchObject({ state: "needs-person", message: "Cancelled" });
  });

  test("automatic starts, network recovery and the five-minute check never ask", async () => {
    registry.close();
    const store = new MachineStore(home);
    store.write({ machines: [entry] });
    const links = sshLinks({
      app: { name: "test", version: "1" },
      env,
      prompts,
      spawn: processes.spawn,
      log: () => {},
    });
    registry = new MachineRegistry({
      store,
      ...links,
      local: new ServerConnection({
        app: { name: "test", version: "1" },
        socket: "local",
        openCarrier: () => ({ write() {}, unsentBytes: () => 0, close() {} }),
      }),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setStandIn(bin, { exit: 255 });
    registry.start();
    await until(() => state().state === "unavailable", "first failure");
    setStandIn(bin, { stdout: "WHALESHARK-ATTACH 1 not-installed\n", hang: true });
    registry.networkBack();
    await until(() => state().state === "not-installed", "network recovery");
    await vi.advanceTimersByTimeAsync(300_000);
    await until(() => standInLinks(bin).length === 3, "the scheduled recheck");
    await registry.describe(entry.id);
    for (const call of standInCalls(bin)) {
      expect(call.env).toMatchObject(clean);
      expect(call.hasToken).toBe(false);
      if (call.args.includes("-V") || call.args.includes("-G")) continue;
      expect(call.args).toContain("BatchMode=yes");
      expect(call.args).toContain("StrictHostKeyChecking=yes");
    }
  });
});
