import { bestEffort } from "../best-effort.ts";
import type { ChildProcess } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import headless from "@xterm/headless";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { errorCode, maxTerminalSnapshotBytes } from "@whaleshark/protocol";
import { standIn } from "../../../../packages/local-server/src/test-system.ts";
import { Programs } from "../program.ts";
import { endProcessesWith, processesWith } from "../test-processes.ts";
import { TestClock } from "../test-sessions.ts";
import { HostConnection } from "./host-connection.ts";
import { Terminals } from "./terminals.ts";
import { discoverWindowsShells, windowsLaunch } from "./shell.ts";
import * as pty from "./pty.ts";
import { HostedTerminal, maxWaitingInput } from "./hosted-terminal.ts";
import { idleExitMs, TerminalHost } from "./host.ts";
import {
  parseHostMessage,
  parseHostTerminal,
  parseServerMessage,
  type HostRequest,
  terminalsSocketName,
  type HostTerminal,
  type ReadResult,
} from "./host-protocol.ts";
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

  test("a Windows host receives shell choices and input over its private pipe", async () => {
    const { system: local, records, listeners } = standIn();
    const folder = "D:\\" + "Long folder\\".repeat(12) + "Data";
    const system = new Programs(true, {
      isFile: (file) => ["D:\\Git\\cmd\\git.exe", "D:\\Git\\bin\\bash.exe"].includes(file),
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    });
    const options = { system, local, dataDir: folder, clock: new TestClock(), log: vi.fn() };
    const server = new TerminalHost({ ...options, exit: vi.fn() });
    const launch = vi.fn();
    const terminals = new Terminals({
      ...options,
      folder: async () => root,
      environment: async () => ({ ...environment(), Path: "D:\\Git\\cmd" }),
      windowsShell: () => "git-bash",
      shell: () => shell,
      launch,
      checkCreate: vi.fn(),
    });
    const real = pty.startPty;
    const start = vi
      .spyOn(pty, "startPty")
      .mockImplementation((_exe, args, settings) => real("/bin/bash", args, settings));
    try {
      await terminals.settled();
      await server.listen();
      expect([...records.keys()]).toEqual([folder + "\\terminal-host\\server.pipe.json"]);
      const command = { name: "Build", line: "printf 'built 🐋'; exit 17" };
      const terminal = await terminals.create(
        { session: "s" },
        { cols: 80, rows: 24 },
        "user",
        undefined,
        undefined,
        command,
      );
      expect(launch).not.toHaveBeenCalled();
      expect(start).toHaveBeenCalledTimes(1);
      expect(start.mock.calls[0]!.slice(0, 2)).toEqual([
        "D:\\Git\\bin\\bash.exe",
        ["-c", command.line],
      ]);
      await until(() => terminals.list()[0]?.state === "exited", "the Windows host to report exit");
      expect(terminals.list()[0]).toMatchObject({ id: terminal.id, exit: { code: 17 } });
      expect((await terminals.read(terminal.id, 1)).lines).toEqual(["built 🐋"]);

      const write = vi.fn();
      start.mockReturnValueOnce({
        _fd: -1,
        write,
        onData: vi.fn(),
        onExit: vi.fn(),
      } as unknown as ReturnType<typeof pty.startPty>);
      const prompt = await terminals.create({ project: "p" }, { cols: 80, rows: 24 }, "user");
      const hosted = server.terminals.find(({ record }) => record.id === prompt.id)!;
      expect(hosted.input(Buffer.from("g"))).toBe(true);
      expect(hosted.input(new Uint8Array(maxWaitingInput + 1))).toBe(false);
      await terminals.input(prompt.id, "it 🐋\r", "user");
      expect(write.mock.calls).toEqual([[Buffer.from("g")], [Buffer.from("it 🐋\r")]]);
      write.mockImplementationOnce(() => {
        throw new Error("Pipe closed");
      });
      await expect(terminals.input(prompt.id, "x", "agent")).rejects.toMatchObject({
        code: errorCode.internal,
      });
      expect((await terminals.read(terminal.id, 1)).lines).toEqual(["built 🐋"]);
    } finally {
      terminals.stop();
      server.end("after the test");
      start.mockRestore();
    }
    expect(records.size).toBe(0);
    expect(listeners.size).toBe(0);
  });

  test("a Windows host releases its lock if it cannot publish its pipe", async () => {
    const { system: local, records, listeners } = standIn();
    const options = { local, dataDir: "D:\\Data", log: vi.fn(), exit: vi.fn() };
    const host = new TerminalHost(options);
    const write = vi.spyOn(local.files, "write").mockImplementationOnce(() => {
      throw Object.assign(new Error("Denied"), { code: "EACCES" });
    });
    try {
      await expect(host.listen()).rejects.toMatchObject({ code: "EACCES" });
      expect(listeners.size).toBe(0);
      await host.listen();
      const other = new TerminalHost(options);
      await expect(other.listen()).rejects.toThrow("Another server");
      expect(records.size).toBe(1);
    } finally {
      write.mockRestore();
      host.end("after the test");
    }
    expect(listeners.size).toBe(0);
    expect(records.size).toBe(0);
  });

  test.each([false, true])(
    "Windows host capability %s controls delivery of each new shell choice",
    async (capable) => {
      const request = vi.fn(async (payload: HostRequest) => {
        expect(parseServerMessage({ type: "request", id: 1, ...payload })).toMatchObject(
          JSON.parse(JSON.stringify(payload)),
        );
        throw new Error("Failed spawn");
      });
      let choice: "git-bash" | "powershell" = "git-bash";
      const connection = { close: vi.fn(), request } as unknown as HostConnection;
      const probe = vi.spyOn(HostConnection, "probe").mockImplementation(async (_path, events) => {
        await Promise.resolve();
        const hello = parseHostMessage({
          type: "hello",
          hostProtocol: 1,
          commands: true,
          ...(capable && { windowsShell: true }),
          pid: 42,
          terminals: [],
        });
        if (hello?.type !== "hello") throw new Error("Expected host hello");
        events.hello(hello, connection);
        return { kind: "answered", connection };
      });
      const terminals = new Terminals({
        dataDir: "D:\\Data",
        clock: new TestClock(),
        log: vi.fn(),
        system: new Programs(true, {
          isFile: () => true,
          checkExecute: vi.fn(),
          readLauncher: vi.fn(),
        }),
        folder: async () => root,
        environment: async () => ({ Path: "D:\\Git\\cmd" }),
        windowsShell: () => choice,
        shell: () => shell,
        launch: vi.fn(),
        checkCreate: vi.fn(),
      });
      try {
        for (const command of [undefined, { name: "Build", line: "make" }]) {
          await expect(
            terminals.create(
              { session: "s" },
              { cols: 80, rows: 24 },
              "user",
              undefined,
              undefined,
              command,
            ),
          ).rejects.toThrow(capable ? "Failed spawn" : "Restart the terminal host");
          choice = "powershell";
        }
        if (capable) {
          expect(request).toHaveBeenCalledTimes(2);
          expect(request.mock.calls[0]![0]).toMatchObject({
            shell: "D:\\Git\\bin\\bash.exe",
            windowsShell: "git-bash",
          });
          expect(request.mock.calls[1]![0]).toMatchObject({
            shell: "D:\\Git\\cmd\\powershell.exe",
            windowsShell: "powershell",
            command: { name: "Build", line: "make" },
          });
        } else expect(request).not.toHaveBeenCalled();
      } finally {
        terminals.stop();
        probe.mockRestore();
      }
    },
  );

  test.each(["script", "fallback", "prompt", "cleared prompt", "cleared command", "late clear"])(
    "the Windows host preserves terminal output for %s",
    async (kind) => {
      const bash = "C:\\My Git\\bin\\bash.exe";
      const powershell = "D:\\Tools\\pwsh.exe";
      const system = new Programs(true, {
        isFile: (path) =>
          path === powershell ||
          (kind === "script" && [bash, "C:\\My Git\\cmd\\git.exe"].includes(path)),
        checkExecute: vi.fn(),
        readLauncher: vi.fn(),
      });
      const env = { ...environment(), Path: "D:\\Tools;C:\\My Git\\cmd" };
      const launch = windowsLaunch("git-bash", discoverWindowsShells(system, env, "git-bash"));
      const command = kind.endsWith("prompt") ? undefined : { name: "Setup", line: "./setup.sh" };
      const prefix =
        kind === "late clear"
          ? "\x1b[2J\x1b[H"
          : kind.startsWith("cleared")
            ? "\x1b[?25l\x1b[2J\x1b[m\x1b[H"
            : "";
      const text = kind.endsWith("prompt")
        ? "PowerShell 7.5.0\nPS C:\\> g\x1b[2;9Hgi\x1b[2;9Hgit"
        : "ready";
      const clock = new TestClock();
      writeFileSync(
        join(root, "setup.sh"),
        "#!/usr/bin/env bash\nprintf 'script ran 🐋\\n'\nexit 19\n",
        { mode: 0o700 },
      );
      const real = pty.startPty;
      const start = vi
        .spyOn(pty, "startPty")
        .mockImplementation((_exe, args, options) =>
          real(
            "/bin/bash",
            kind === "script" ? args : ["-c", "printf '%s\\n' '" + prefix + text + "'"],
            prefix ? { ...options, encoding: "utf8" } : options,
          ),
        );
      let terminal: HostedTerminal | undefined;
      try {
        terminal = new HostedTerminal(
          {
            record: {
              id: "t",
              number: 1,
              target: { session: "s" },
              name: "Test",
              command,
              title: null,
              folder: root,
              startedBy: "user",
              cols: 120,
              rows: 28,
              state: "running",
              offset: 0,
              agentInputAt: null,
              createdAt: 1,
            },
            ...launch,
            env,
            clock,
            onChanged: vi.fn(),
            onOutput: vi.fn(),
          },
          system,
        );
        if (kind === "late clear") clock.advance(1000);
        await until(() => terminal?.record.state === "exited", "Bash to exit");
        expect(start).toHaveBeenCalledTimes(1);
        expect(start.mock.calls[0]![0]).toBe(kind === "script" ? bash : powershell);
        const output = Buffer.concat(terminal.takeOutput()).toString();
        if (kind === "script") {
          expect(start.mock.calls[0]![1]).toEqual(["-c", "./setup.sh"]);
          expect(terminal.record.shellWarning).toBeUndefined();
          expect(output).toBe("script ran 🐋\r\n");
          expect(terminal.record.exit).toEqual({ code: 19, signal: null });
        } else {
          const warning = "Git Bash is no longer installed. Using Automatic (PowerShell 7).";
          const lines = kind.endsWith("prompt") ? ["PowerShell 7.5.0", "PS C:\\> git"] : ["ready"];
          expect(terminal.read(3).lines).toEqual([...lines, ""]);
          expect(output).toBe(prefix + text.replaceAll("\n", "\r\n") + "\r\n");
          expect(parseHostTerminal(terminal.record)?.shellWarning).toBe(warning);
          const screen = await restore(
            Buffer.from(terminal.snapshot()).toString("base64"),
            120,
            28,
          );
          lines.forEach((line, index) => expect(lineText(screen, index)).toBe(line));
          screen.dispose();
        }
      } finally {
        terminal?.close();
        start.mockRestore();
      }
    },
  );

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
