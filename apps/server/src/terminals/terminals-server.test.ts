import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { dataDir, folder, home, refusal, root, stop } from "../test-session-server.ts";
import { isolatedEnvironment, withTimeout } from "../test-support.ts";
import { terminalsSocketName, type HostTerminal } from "./host-protocol.ts";
import {
  addProject,
  attach,
  createTerminal,
  input,
  shell,
  startTerminalServer,
  terminalClient,
  useTerminalServers,
} from "./test-terminal-server.ts";
import { HostClient, isAlive, startHost, until } from "./test-terminals.ts";

vi.setConfig({ testTimeout: 120_000 });

useTerminalServers();

const terminalLines = (log: string) => log.split("\n").filter((line) => /terminal/i.test(line));

function shellPid(text: string): number {
  const match = /pid (\d+)/.exec(text);
  if (!match) throw new Error("The shell printed no pid");
  return Number(match[1]);
}

describe("terminals on the server", () => {
  test("a project's and a session's terminal are created, attached, typed into, resized, exited and closed", async () => {
    const server = await startTerminalServer();
    const client = await terminalClient();
    expect((await client.client.call("terminals.list", { watch: true })).terminals).toEqual([]);
    const project = await addProject(client, folder);

    const terminal = await createTerminal(client, { project });
    expect(terminal).toMatchObject({
      target: { project },
      name: "Terminal 1",
      title: null,
      folder,
      startedBy: "user",
      cols: 80,
      rows: 24,
      state: "running",
      agentInputAt: null,
    });
    expect(terminal.id).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    await client.waitForEvent("terminals.changed", ({ terminal: t }) => t.id === terminal.id);

    await attach(client, terminal.id, 1);
    await input(client, terminal.id, "hello there\r");
    await client.waitForText(1, "got hello there\r\nws$ ");

    const resized = (
      await client.client.call("terminals.resize", { terminal: terminal.id, cols: 100, rows: 30 })
    ).terminal;
    expect(resized).toMatchObject({ cols: 100, rows: 30 });
    await client.waitForEvent(
      "terminals.changed",
      ({ terminal: t }) => t.id === terminal.id && t.cols === 100,
    );

    const session = (await client.client.call("sessions.start", { project, agent: "fake" })).session
      .id;
    const ofSession = await createTerminal(client, { session });
    expect(ofSession).toMatchObject({ target: { session }, name: "Terminal 1", folder });
    const second = await createTerminal(client, { project });
    expect(second.name).toBe("Terminal 2");
    expect(
      (await client.client.call("terminals.list", { target: { project } })).terminals.map(
        ({ id }) => id,
      ),
    ).toEqual([terminal.id, second.id]);

    await input(client, terminal.id, "exit 3\r");
    await client.waitForEvent(
      "terminals.changed",
      ({ terminal: t }) => t.id === terminal.id && t.state === "exited",
    );
    const [exited] = (await client.client.call("terminals.list", { target: { project } }))
      .terminals;
    expect(exited).toMatchObject({ state: "exited", exit: { code: 3, signal: null } });
    expect(await refusal(input(client, terminal.id, "more\r"))).toEqual({
      code: errorCode.terminalExited,
      message: "The terminal's shell has exited.",
    });
    expect(
      (
        await refusal(
          client.client.call("terminals.resize", { terminal: terminal.id, cols: 80, rows: 24 }),
        )
      ).code,
    ).toBe(errorCode.terminalExited);
    await attach(client, terminal.id, 2, "got exit 3");

    await client.client.call("terminals.close", { terminal: terminal.id });
    await client.waitForEvent("terminals.removed", ({ terminal: id }) => id === terminal.id);
    expect((await client.client.call("terminals.list", {})).terminals.map(({ id }) => id)).toEqual([
      ofSession.id,
      second.id,
    ]);
    for (const call of [
      input(client, terminal.id, "x"),
      client.client.call("terminals.close", { terminal: terminal.id }),
      client.client.call("terminals.attach", { terminal: terminal.id, transfer: 3 }),
    ]) {
      expect(await refusal(call)).toEqual({
        code: errorCode.notFound,
        message: "No terminal has this id.",
      });
    }

    for (const size of [
      { cols: 19, rows: 24 },
      { cols: 401, rows: 24 },
      { cols: 80, rows: 4 },
      { cols: 80, rows: 201 },
    ]) {
      expect((await refusal(createTerminal(client, { project }, size))).code).toBe(
        errorCode.invalidParams,
      );
    }
    const smallest = await createTerminal(client, { project }, { cols: 20, rows: 5 });
    const largest = await createTerminal(client, { session }, { cols: 400, rows: 200 });
    expect([smallest.name, largest.name]).toEqual(["Terminal 1", "Terminal 2"]);

    const lines = terminalLines(server.stderr());
    expect(lines).toContain(`Created terminal ${terminal.id} for project "${project}"`);
    expect(lines).toContain(`Terminal ${terminal.id} of project "${project}" exited with code 3`);
    expect(lines).toContain(`Closed terminal ${terminal.id} of project "${project}"`);
    expect(lines.filter((line) => line.includes(root))).toEqual([]);
  });

  test("a terminal survives a restart of the server, with its screen and its shell", async () => {
    let server = await startTerminalServer();
    let client = await terminalClient();
    const project = await addProject(client, folder);
    const terminal = await createTerminal(client, { project });
    await attach(client, terminal.id, 1);
    const pid = shellPid(client.text(1));
    await input(client, terminal.id, "before the restart\r");
    await client.waitForText(1, "got before the restart");
    const hostPid = Number(/Started the terminal host, pid (\d+)/.exec(server.stderr())?.[1]);
    expect(isAlive(hostPid)).toBe(true);

    await stop(server);
    expect(isAlive(pid)).toBe(true);
    server = await startTerminalServer();
    client = await terminalClient();
    const [listed] = (await client.client.call("terminals.list", {})).terminals;
    expect(listed).toMatchObject({ id: terminal.id, state: "running", name: "Terminal 1" });
    await attach(client, terminal.id, 1, "got before the restart");
    expect(client.text(1)).toContain(`pid ${pid}`);
    await input(client, terminal.id, "pid\r");
    await client.waitForText(1, `got pid\r\npid ${pid}\r\n`);
    expect(server.stderr()).toContain(
      `Adopted the terminal host, pid ${hostPid}, with 1 terminals`,
    );
  });

  test("a host whose terminal prints without end is adopted after a restart", async () => {
    let server = await startTerminalServer();
    let client = await terminalClient();
    const project = await addProject(client, folder);
    const terminal = await createTerminal(client, { project });
    await attach(client, terminal.id, 1);
    client.counted.add(1);
    await input(client, terminal.id, "flood\r");
    await until(() => client.received(1) > 1024 * 1024, "the flood to arrive");
    await stop(server);
    server = await startTerminalServer();
    await server.waitForLog(/Adopted the terminal host, pid \d+, with 1 terminals/);
    client = await terminalClient();
    expect((await client.client.call("terminals.list", {})).terminals).toMatchObject([
      { id: terminal.id, state: "running" },
    ]);
    await client.client.call("terminals.attach", { terminal: terminal.id, transfer: 1 });
    client.counted.add(1);
    const after = client.received(1);
    await until(() => client.received(1) > after + 1024 * 1024, "the flood after the restart");
  });

  test("a host of another protocol is stopped with its terminals, and a create starts a new one", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    const host = startHost(dataDir, { HOME: home, PATH: "/usr/bin:/bin" }, 2);
    const old = await HostClient.connect(join(dataDir, terminalsSocketName), 2);
    const { terminal } = await old.result<{ terminal: HostTerminal }>({
      op: "create",
      target: { project: "p1" },
      name: "Terminal 1",
      folder,
      shell,
      env: { HOME: home, PATH: "/usr/bin:/bin" },
      startedBy: "user",
      cols: 80,
      rows: 24,
    });
    await old.waitForText(terminal.number, "ws$ ");
    const pid = shellPid(old.text(terminal.number));
    old.close();

    const server = await startTerminalServer();
    await server.waitForLog(
      new RegExp(`Stopped the terminal host, pid ${host.pid}, of version 2; 1 terminals ended`),
    );
    await until(() => !isAlive(host.pid!) && !isAlive(pid), "the old host and its shell to end");
    const client = await terminalClient();
    expect((await client.client.call("terminals.list", {})).terminals).toEqual([]);

    const project = await addProject(client, folder);
    const fresh = await createTerminal(client, { project });
    await attach(client, fresh.id, 1);
    expect(server.stderr()).toMatch(/Started the terminal host, pid \d+/);
  });

  test("a leftover socket with no host is removed, and a create starts a host", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    const socket = join(dataDir, terminalsSocketName);
    const leaver = spawn(
      process.execPath,
      [
        "-e",
        "require('node:net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))",
        socket,
      ],
      { stdio: "ignore" },
    );
    await withTimeout(
      new Promise((resolve) => leaver.once("exit", resolve)),
      10_000,
      "the socket's owner to end",
    );
    expect(existsSync(socket)).toBe(true);

    const server = await startTerminalServer();
    await server.waitForLog(/Removed the terminal host's socket, which no host answered on/);
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const terminal = await createTerminal(client, { project });
    await attach(client, terminal.id, 1);
  });

  test("two clients attached to one terminal see the same output, and one leaving changes nothing for the other", async () => {
    await startTerminalServer();
    const first = await terminalClient();
    const second = await terminalClient();
    const project = await addProject(first, folder);
    const terminal = await createTerminal(first, { project });
    await attach(first, terminal.id, 7);
    await attach(second, terminal.id, 7);
    await attach(second, terminal.id, 8);
    expect(
      (
        await refusal(
          second.client.call("terminals.attach", { terminal: terminal.id, transfer: 8 }),
        )
      ).code,
    ).toBe(errorCode.invalidParams);

    await input(first, terminal.id, "shared\r");
    for (const [client, transfer] of [
      [first, 7],
      [second, 7],
      [second, 8],
    ] as const) {
      await client.waitForText(transfer, "got shared\r\n");
    }
    await second.client.call("terminals.detach", { transfer: 8 });
    await second.client.call("terminals.detach", { transfer: 99 });
    first.close();
    await input(second, terminal.id, "after\r");
    await second.waitForText(7, "got after\r\n");
    expect(second.text(8)).not.toContain("got after");
  });

  test("a server under the service manager started through the test entry starts its host detached", async () => {
    const bin = join(root, "fake-bin");
    mkdirSync(bin);
    const marker = join(root, "systemd-run-called");
    writeFileSync(join(bin, "systemd-run"), `#!/bin/sh\n: > '${marker}'\nexit 1\n`, {
      mode: 0o755,
    });
    const server = await startTerminalServer({
      INVOCATION_ID: "0123456789abcdef0123456789abcdef",
      PATH: `${bin}:${isolatedEnvironment().PATH}`,
    });
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const terminal = await createTerminal(client, { project });
    await attach(client, terminal.id, 1);
    expect(existsSync(marker)).toBe(false);
    const hostPid = Number(/Started the terminal host, pid (\d+)/.exec(server.stderr())?.[1]);
    const stat = readFileSync(`/proc/${hostPid}/stat`, "utf8");
    const [, , , session] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    expect(Number(session)).toBe(hostPid);
  });
});

describe("uploads beside terminals", () => {
  test("an upload on the transfer of an attached terminal is refused, and the terminal's output goes on", async () => {
    await startTerminalServer();
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const terminal = await createTerminal(client, { project });
    await attach(client, terminal.id, 4);
    expect(
      await refusal(
        client.client.call("attachments.upload", { name: "notes.txt", size: 10, transfer: 4 }),
      ),
    ).toEqual({
      code: errorCode.invalidParams,
      message: "This connection already has an open transfer numbered 4.",
    });
    await input(client, terminal.id, "still here\r");
    await client.waitForText(4, "got still here\r\nws$ ");
    expect(existsSync(join(dataDir, "attachments"))).toBe(false);
  });
});
