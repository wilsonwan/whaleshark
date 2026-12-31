import { bestEffort } from "../best-effort.ts";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import headless from "@xterm/headless";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { errorCode, maxTerminalSnapshotBytes } from "@whaleshark/protocol";
import { Programs } from "../program.ts";
import { endProcessesWith, processesWith } from "../test-processes.ts";
import { TestClock } from "../test-sessions.ts";
import { HostedTerminal } from "./hosted-terminal.ts";
import { idleExitMs, TerminalHost } from "./host.ts";
import { terminalsSocketName, type HostTerminal, type ReadResult } from "./host-protocol.ts";
import { writeTestShell } from "./test-shell.ts";
import { HostClient, isAlive, startHost, until } from "./test-terminals.ts";

vi.setConfig({ testTimeout: 60_000 });

const maxWaitingOutput = 1024 * 1024;

let root: string;
let dataDir: string;
let home: string;
let shell: string;
let host: ChildProcess | undefined;
const inProcessHosts: TerminalHost[] = [];
let client: HostClient | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  dataDir = join(root, "data");
  home = join(root, "home");
  mkdirSync(dataDir, { mode: 0o700 });
  mkdirSync(home, { mode: 0o700 });
  shell = writeTestShell(join(root, "bin"));
});

afterEach(async () => {
  client?.close();
  client = undefined;
  for (const each of inProcessHosts.splice(0)) each.end("after the test");
  const pid = host?.pid;
  if (pid !== undefined) {
    bestEffort(() => {
      process.kill(-pid, "SIGKILL");
    });
  }
  host = undefined;
  await endProcessesWith(root);
  rmSync(root, { recursive: true, force: true });
});

const environment = () => ({ HOME: home, PATH: "/usr/bin:/bin" });

async function connectHost(version?: number): Promise<HostClient> {
  host = startHost(dataDir, environment(), version);
  client = await HostClient.connect(join(dataDir, terminalsSocketName), version);
  return client;
}

async function listenInProcess(clock?: TestClock, system?: Programs): Promise<number[]> {
  const exits: number[] = [];
  const inProcess = new TerminalHost({
    system,
    dataDir,
    log: () => {},
    exit: (code) => exits.push(code),
    clock,
  });
  inProcessHosts.push(inProcess);
  await inProcess.listen();
  return exits;
}

async function connectInProcess(system?: Programs): Promise<HostClient> {
  await listenInProcess(undefined, system);
  client = await HostClient.connect(join(dataDir, terminalsSocketName));
  return client;
}

async function create(
  connection: HostClient,
  size = { cols: 80, rows: 24 },
  target = { project: "p1" },
): Promise<HostTerminal> {
  const { terminal } = await connection.result<{ terminal: HostTerminal }>({
    op: "create",
    target,
    name: "Terminal 1",
    folder: root,
    shell,
    env: environment(),
    startedBy: "user",
    ...size,
  });
  await connection.waitForText(terminal.number, "ws$ ");
  return terminal;
}

const input = (connection: HostClient, terminal: HostTerminal, data: string) =>
  connection.result({ op: "input", terminal: terminal.id, data, from: "user" });

function shellPid(connection: HostClient, terminal: HostTerminal): number {
  const match = /pid (\d+)/.exec(connection.text(terminal.number));
  if (!match) throw new Error("The shell printed no pid");
  return Number(match[1]);
}

async function restore(snapshot: string, cols: number, rows: number): Promise<headless.Terminal> {
  const screen = new headless.Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
  await new Promise<void>((resolve) => screen.write(Buffer.from(snapshot, "base64"), resolve));
  return screen;
}

function lineText(screen: headless.Terminal, index: number): string {
  return screen.buffer.active.getLine(index)?.translateToString(true) ?? "";
}

describe("the terminal host", () => {
  test("runs a shell with the terminal's variables: output, read, resize, an exit code and a signal", async () => {
    const connection = await connectInProcess();
    const terminal = await create(connection);
    expect(terminal).toMatchObject({ state: "running", cols: 80, rows: 24, offset: 0 });
    expect(terminal.id).toMatch(/^[0-9a-f]{8}-1$/);
    expect(terminal.shellPid).toBe(shellPid(connection, terminal));
    expect(terminal.launchMark).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(processesWith(`WHALESHARK_TERMINAL_LAUNCH=${terminal.launchMark}\0`)).toEqual([
      shellPid(connection, terminal),
    ]);
    expect(processesWith(`WHALESHARK_TERMINAL=${terminal.id}\0`)).toEqual([
      shellPid(connection, terminal),
    ]);
    expect(processesWith(`COLORTERM=truecolor\0`)).toContain(shellPid(connection, terminal));

    await input(connection, terminal, "lines 5\n");
    await connection.waitForText(terminal.number, "line 5\r\nws$ ");
    const read = await connection.result<ReadResult>({
      op: "read",
      terminal: terminal.id,
      lines: 3,
    });
    expect(read).toEqual({
      lines: ["line 4", "line 5", "ws$"],
      cursor: { row: 8, col: 4 },
      alternate: false,
      offset: connection.received(terminal.number),
    });
    const { terminal: resized } = await connection.result<{ terminal: HostTerminal }>({
      op: "resize",
      terminal: terminal.id,
      cols: 100,
      rows: 30,
    });
    expect(resized).toMatchObject({ cols: 100, rows: 30 });

    await input(connection, terminal, "exit 7\n");
    const exited = await connection.waitForChange(
      (each) => each.id === terminal.id && each.state === "exited",
    );
    expect(exited.exit).toEqual({ code: 7, signal: null });
    expect(exited.offset).toBe(connection.received(terminal.number));
    const refused = await connection.request({
      op: "input",
      terminal: terminal.id,
      data: "x",
      from: "user",
    });
    expect(refused).toMatchObject({ error: { code: "terminal_exited" } });

    const signalled = await create(connection, undefined, { project: "p2" });
    await input(connection, signalled, "signal TERM\n");
    const killed = await connection.waitForChange(
      (each) => each.id === signalled.id && each.state === "exited",
    );
    expect(killed.exit).toEqual({ code: null, signal: "SIGTERM" });
  });

  test("closing hangs up the shell, and kills one that ignores the hang-up", async () => {
    const connection = await connectInProcess();
    const terminal = await create(connection);
    const pid = shellPid(connection, terminal);
    await input(connection, terminal, "ignore-hangup\n");
    await connection.waitForText(terminal.number, "ignoring hangups");

    expect(await connection.result({ op: "close", terminal: terminal.id })).toEqual({});
    await until(() => existsSync(join(home, "hangup")), "the shell to see the hang-up");
    await until(() => !isAlive(pid), "the shell to be killed");
    const gone = await connection.request({ op: "snapshot", terminal: terminal.id });
    expect(gone).toMatchObject({ error: { code: "not_found" } });
  });

  test("refuses a shell that does not exist, and lists no terminal", async () => {
    const connection = await connectInProcess();
    const reply = await connection.request({
      op: "create",
      target: { project: "p1" },
      name: "Terminal 1",
      folder: root,
      shell: join(root, "no-shell"),
      env: environment(),
      startedBy: "user",
      cols: 80,
      rows: 24,
    });
    expect(reply).toMatchObject({
      error: { code: "internal", message: "The shell could not be started." },
    });
    connection.close();
    client = await HostClient.connect(join(dataDir, terminalsSocketName));
    expect((await client.hello()).terminals).toEqual([]);
  });

  test("a saved command runs in sh with its own quotes, folder and final output", async () => {
    const folder = join(root, "a & b's project");
    mkdirSync(folder);
    const command = { name: "Build", line: `printf '%s\\n' 'two words & $HOME' "$PWD"; exit 17` };
    const terminal = new HostedTerminal({
      record: {
        id: "t",
        number: 1,
        target: { session: "s" },
        name: command.name,
        command,
        title: null,
        folder,
        startedBy: "user",
        cols: 160,
        rows: 28,
        state: "running",
        offset: 0,
        agentInputAt: null,
        createdAt: 1,
      },
      shell,
      env: { ...environment(), SHELL: shell },
      clock: new TestClock(),
      onOutput: () => {},
      onChanged: () => {},
    });
    try {
      await until(() => terminal.record.state === "exited", "the command to exit");
      expect(terminal.record.exit).toEqual({ code: 17, signal: null });
      expect(Buffer.concat(terminal.takeOutput()).toString()).toBe(
        `two words & $HOME\r\n${folder}\r\n`,
      );
      expect(terminal.read(3).lines).toEqual(["two words & $HOME", folder, ""]);
    } finally {
      terminal.close();
    }
  });

  test("a Windows refusal reports the reason without creating a terminal", async () => {
    const system = new Programs(true, {
      isFile: () => false,
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    });
    const connection = await connectInProcess(system);
    const request = {
      op: "create" as const,
      target: { session: "s" },
      name: "Build",
      folder: root,
      shell,
      env: { Path: "D:\\Tools", SHELL: shell },
      startedBy: "user" as const,
      cols: 80,
      rows: 24,
    };
    const missing = {
      code: errorCode.internal,
      message: "PowerShell could not be found. Looked for pwsh.exe and powershell.exe.",
    };
    expect(await connection.request(request)).toMatchObject({ error: missing });
    const run = (line: string) =>
      connection.request({ ...request, command: { name: request.name, line } });
    expect(await run("Write-Output '#!'")).toMatchObject({ error: missing });
    expect(await run("#!/bin/bash")).toMatchObject({
      error: {
        code: errorCode.unsupported,
        message:
          "Windows cannot run a script beginning with #! here. Enter a PowerShell command instead.",
      },
    });
    connection.close();
    client = await HostClient.connect(join(dataDir, terminalsSocketName));
    expect((await client.hello()).terminals).toEqual([]);
  });

  test("a snapshot holds the last 1,000 lines of scrollback, the text, its colours, the cursor and the alternate screen", async () => {
    const connection = await connectInProcess();
    const long = await create(connection, undefined, { project: "p2" });
    await input(connection, long, "lines 1500\n");
    await connection.waitForText(long.number, "line 1500\r\nws$ ");
    const scrolled = await connection.result<{ snapshot: string }>({
      op: "snapshot",
      terminal: long.id,
    });
    expect((await restore(scrolled.snapshot, 80, 24)).buffer.active.length).toBe(1000 + 24);

    const terminal = await create(connection);
    await input(connection, terminal, "red\n");
    await connection.waitForText(terminal.number, "red text\u001b[0m\r\nws$ ");
    const first = await connection.result<{ offset: number; snapshot: string }>({
      op: "snapshot",
      terminal: terminal.id,
    });
    expect(first.offset).toBe(connection.received(terminal.number));
    const screen = await restore(first.snapshot, 80, 24);
    const read = await connection.result<ReadResult>({
      op: "read",
      terminal: terminal.id,
      lines: 3,
    });
    expect(read.lines).toEqual(["got red", "red text", "ws$"]);
    expect(screen.buffer.active.cursorX).toBe(read.cursor.col);
    expect(screen.buffer.active.cursorY).toBe(read.cursor.row);
    const redLine = screen.buffer.active.getLine(read.cursor.row - 1);
    expect(redLine?.translateToString(true)).toBe("red text");
    expect(redLine?.getCell(0)?.getFgColor()).toBe(1);
    expect(redLine?.getCell(0)?.isFgPalette()).toBe(true);

    await input(connection, terminal, "alternate\n");
    await connection.waitForText(terminal.number, "on the alternate screen\r\nws$ ");
    const second = await connection.result<{ snapshot: string }>({
      op: "snapshot",
      terminal: terminal.id,
    });
    const alternate = await restore(second.snapshot, 80, 24);
    expect(alternate.buffer.active.type).toBe("alternate");
    expect(lineText(alternate, 0)).toBe("on the alternate screen");
    const readAlternate = await connection.result<ReadResult>({
      op: "read",
      terminal: terminal.id,
      lines: 2,
    });
    expect(readAlternate).toMatchObject({
      alternate: true,
      lines: ["on the alternate screen", "ws$"],
    });
  });

  test("a snapshot over 4 MiB keeps fewer lines of scrollback", async () => {
    const connection = await connectInProcess();
    const terminal = await create(connection, { cols: 400, rows: 200 });
    await input(connection, terminal, "colours 1100\n");
    await connection.waitForText(terminal.number, "coloured", 30_000);
    const { snapshot } = await connection.result<{ snapshot: string }>({
      op: "snapshot",
      terminal: terminal.id,
    });
    const bytes = Buffer.from(snapshot, "base64").length;
    expect(bytes).toBeLessThanOrEqual(maxTerminalSnapshotBytes);
    expect(bytes).toBeGreaterThan(maxTerminalSnapshotBytes / 4);
    const screen = await restore(snapshot, 400, 200);
    expect(screen.buffer.active.length).toBe(250 + 200);
  });

  test("a flood is paused while the server does not take it, and other terminals go on", async () => {
    const connection = await connectInProcess();
    const flooding = await create(connection);
    const quiet = await create(connection, undefined, { project: "p2" });
    connection.withheld.add(flooding.number);
    await input(connection, flooding, "flood\n");

    let round = 0;
    const echo = async () => {
      round++;
      await input(connection, quiet, `round ${round}\n`);
      await connection.waitForText(quiet.number, `got round ${round}`);
    };
    let seen = -1;
    for (;;) {
      await echo();
      const received = connection.received(flooding.number);
      if (received === seen && received >= maxWaitingOutput) break;
      seen = received;
    }
    const readBeforeThePause = 128 * 1024;
    expect(seen).toBeLessThanOrEqual(maxWaitingOutput + readBeforeThePause);

    connection.withheld.delete(flooding.number);
    connection.send({ type: "ack", number: flooding.number, bytes: seen });
    await until(() => connection.received(flooding.number) > seen, "the flood to resume");
    await connection.result({ op: "close", terminal: flooding.id });
  });

  test("a host that ends leaves alone a socket another host bound in its place", async () => {
    const connection = await connectHost();
    const path = join(dataDir, terminalsSocketName);
    rmSync(path);
    const newer = createServer();
    await new Promise<void>((resolve) => newer.listen(path, resolve));
    try {
      connection.send({ type: "stop" });
      await until(() => connection.closed, "the host to end");
      await until(() => host?.exitCode !== null, "the host to exit");
      expect(existsSync(path)).toBe(true);
    } finally {
      await new Promise((resolve) => newer.close(resolve));
    }
  });

  test("a host serves one server at a time, and a server of this version adopts its terminals", async () => {
    const first = await connectInProcess();
    const terminal = await create(first);
    await input(first, terminal, "lines 2\n");
    await first.waitForText(terminal.number, "line 2");
    const refused = connect(join(dataDir, terminalsSocketName));
    let received = 0;
    refused.on("data", (chunk: Buffer) => (received += chunk.length));
    await new Promise((resolve) => refused.once("close", resolve));
    expect(received).toBe(0);
    expect(first.closed).toBe(false);

    first.close();
    await until(() => first.closed, "the first server to leave");
    const second = await HostClient.connect(join(dataDir, terminalsSocketName));
    client = second;
    const hello = await second.hello();
    expect(hello.terminals.map((each) => each.id)).toEqual([terminal.id]);
    expect(hello.pid).toBe(process.pid);
    await input(second, terminal, "lines 1\n");
    await second.waitForText(terminal.number, "line 1");
  });

  test("a host stops when a server of another version tells it to, and its shells end", async () => {
    const first = await connectHost(2);
    const terminal = await create(first);
    const pid = shellPid(first, terminal);
    first.close();
    await until(() => first.closed, "the first server to leave");
    const refused = await HostClient.connect(join(dataDir, terminalsSocketName), 1);
    client = refused;
    await refused.hello();
    refused.send({ type: "request", id: 1, op: "close", terminal: terminal.id });
    await until(() => refused.closed, "the host to refuse a request of another version");
    expect(isAlive(pid)).toBe(true);
    const connection = await HostClient.connect(join(dataDir, terminalsSocketName), 1);
    client = connection;
    connection.send({ type: "stop" });
    await until(() => connection.closed, "the host to close");
    await until(() => !isAlive(pid), "the shell to end");
    expect(existsSync(join(dataDir, terminalsSocketName))).toBe(false);
  });
});

describe("the host's exit when idle", () => {
  test("comes 60 seconds after its last running terminal ends", async () => {
    const clock = new TestClock();
    const exits = await listenInProcess(clock);
    const connection = await HostClient.connect(join(dataDir, terminalsSocketName));
    client = connection;
    clock.advance(idleExitMs - 1);
    const terminal = await create(connection);
    clock.advance(idleExitMs);
    expect(exits).toEqual([]);

    await input(connection, terminal, "exit 0\n");
    await connection.waitForChange((each) => each.state === "exited");
    clock.advance(idleExitMs - 1);
    expect(exits).toEqual([]);
    clock.advance(1);
    expect(exits).toEqual([0]);
    expect(existsSync(join(dataDir, terminalsSocketName))).toBe(false);
  });
});
