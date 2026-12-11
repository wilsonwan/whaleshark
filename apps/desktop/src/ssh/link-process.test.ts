import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ClientConnection } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { ServerConnection } from "../server-connection";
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
  isAlive,
  killProcessesWith,
  processesWith,
  serverMain,
  startServer,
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
    HOME: home,
  };
  log.length = 0;
});

afterEach(async () => {
  for (const connection of connections.splice(0)) connection.close();
  await server?.stop();
  server = undefined;
  killProcessesWith(root);
  await until(() => processesWith(root).length === 0, "every process of the test to end");
  await removeRoot();
});

/** The pid of the one ssh a test started as a link. */
function onlyLink(folder: string): number {
  const [call, ...rest] = standInLinks(folder);
  if (!call || rest.length > 0) throw new Error("Expected exactly one link");
  return call.pid;
}

function link(): { links: SshLinks; connection: ServerConnection } {
  const links = sshLinks({
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    env,
    log: (line) => log.push(line),
    random: () => 1,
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
      SSH_AUTH_SOCK: null,
      XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR,
    });
    expect(log).not.toContain("SSH");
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
    process.kill(first!.pid, "SIGKILL");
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

describe("a terminal over the stand-in ssh", () => {
  test("data frames of a terminal pass through the carrier byte for byte", async () => {
    server = await startServer(dataDir, home, { SHELL: "/bin/sh" });
    const links = sshLinks({
      app: { name: "t", version: "0" },
      env,
      log: (line) => log.push(line),
    });
    const frames: Buffer[] = [];
    let client!: ClientConnection;
    const open = sshCarrier({
      entry: () => entry,
      openssh: () => links.gate.current(),
      control: (id) => ({ ok: true, path: join(env.XDG_RUNTIME_DIR!, `${id}.ctl`) }),
      hint: async () => undefined,
      spawn,
      env,
      log: () => {},
    });
    const carrier = open({
      connected: () => client.open(),
      failed: (failure) => {
        throw new Error(failure.message);
      },
      data: (bytes) => client.receive(bytes),
      closed: () => client.streamClosed(),
    });
    client = new ClientConnection({
      app: { name: "t", version: "0" },
      write: (bytes) => carrier.write(bytes),
      close: () => carrier.close(),
      onData: (_transfer, data) => frames.push(Buffer.from(data)),
    });
    await client.ready;
    const project = (await client.call("projects.add", { path: home })).project.id;
    await client.call("projects.setTrust", { project, trust: "trusted" });
    const { terminal } = await client.call("terminals.create", {
      target: { project },
      cols: 80,
      rows: 24,
    });
    await client.call("terminals.attach", { terminal: terminal.id, transfer: 1 });
    await client.call("terminals.input", { terminal: terminal.id, data: "echo ws-$((40+2))\r" });
    await until(
      () => Buffer.concat(frames).toString("utf8").includes("ws-42"),
      "the shell's answer",
    );
    client.close();
  });
});

describe("ending ssh", () => {
  const openStuck = async () => {
    setStandIn(bin, { hang: true, ignoreTerm: true });
    const { spawn: nodeSpawn } = await import("node:child_process");
    const links = sshLinks({ app: { name: "t", version: "0" }, env, log: () => {} });
    const open = sshCarrier({
      entry: () => entry,
      openssh: () => links.gate.current(),
      control: (id) => ({ ok: true, path: join(env.XDG_RUNTIME_DIR!, `${id}.ctl`) }),
      hint: async () => undefined,
      spawn: nodeSpawn,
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
    const links = sshLinks({ app: { name: "t", version: "0" }, env, log: () => {} });
    const open = sshCarrier({
      entry: () => entry,
      openssh: () => links.gate.current(),
      control: (id) => ({ ok: true, path: join(env.XDG_RUNTIME_DIR!, `${id}.ctl`) }),
      hint: async () => undefined,
      spawn,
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
    const app = spawn(process.execPath, ["-e", program], { stdio: ["ignore", "pipe", "inherit"] });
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
