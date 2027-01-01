import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { dataDir, folder, refusal, root, stop } from "../test-session-server.ts";
import { isolatedEnvironment } from "../test-support.ts";
import {
  addProject,
  attach,
  createTerminal,
  input,
  startTerminalServer,
  terminalClient,
  useTerminalServers,
} from "./test-terminal-server.ts";
import { isAlive } from "./test-terminals.ts";

vi.setConfig({ testTimeout: 120_000 });

useTerminalServers();

const terminalLines = (log: string) => log.split("\n").filter((line) => /terminal/i.test(line));

function shellPid(text: string): number {
  const match = /pid (\d+)/.exec(text);
  if (!match) throw new Error("The shell printed no pid");
  return Number(match[1]);
}

describe("terminals on the server", () => {
  test("a project's and a session's terminal are created, attached, typed into, resized, exited and closed, and two clients share one", async () => {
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
    expect(
      await refusal(
        client.client.call("attachments.upload", { name: "notes.txt", size: 10, transfer: 1 }),
      ),
    ).toEqual({
      code: errorCode.invalidParams,
      message: "This connection already has an open transfer numbered 1.",
    });
    expect(existsSync(join(dataDir, "attachments"))).toBe(false);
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

    const other = await terminalClient();
    const shared = await createTerminal(client, { project });
    await attach(client, shared.id, 7);
    await attach(other, shared.id, 7);
    await attach(other, shared.id, 8);
    expect(
      (await refusal(other.client.call("terminals.attach", { terminal: shared.id, transfer: 8 })))
        .code,
    ).toBe(errorCode.invalidParams);
    await input(client, shared.id, "shared\r");
    for (const [each, transfer] of [
      [client, 7],
      [other, 7],
      [other, 8],
    ] as const) {
      await each.waitForText(transfer, "got shared\r\n");
    }
    await other.client.call("terminals.detach", { transfer: 8 });
    await other.client.call("terminals.detach", { transfer: 99 });
    client.close();
    await input(other, shared.id, "after\r");
    await other.waitForText(7, "got after\r\n");
    expect(other.text(8)).not.toContain("got after");
  });

  test("a terminal is read as text by its own target only", async () => {
    await startTerminalServer();
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const target = { project };
    await client.client.call("terminals.list", { watch: true });
    const terminal = await createTerminal(client, target, { cols: 20, rows: 5 });
    await attach(client, terminal.id, 1);
    const long = `long ${"w".repeat(50)} end`;
    await input(client, terminal.id, "red\r");
    await client.waitForText(1, "red text");
    await input(client, terminal.id, `${long}\r`);
    await client.waitForText(1, "end\r\nws$ ");

    const read = await client.client.call("terminals.read", { target, terminal: terminal.id });
    expect(read.cut).toBe(false);
    expect(read.lines).toContain("red text");
    expect(read.lines.slice(-3)).toEqual([`ws$ ${long}`, `got ${long}`, "ws$"]);
    expect(read.lines.join("")).not.toContain("\u001b");

    for (const params of [
      { target: { project: "another" }, terminal: terminal.id },
      { target: { session: project }, terminal: terminal.id },
      { target, terminal: "unknown" },
    ]) {
      expect((await refusal(client.client.call("terminals.read", params))).code).toBe(
        errorCode.notFound,
      );
    }
    await input(client, terminal.id, "exit 3\r");
    await client.waitForEvent("terminals.changed", ({ terminal: { exit } }) => exit?.code === 3);
    const after = await client.client.call("terminals.read", { target, terminal: terminal.id });
    expect(after.lines).toContain("red text");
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

test.runIf(process.platform === "linux")(
  "Linux openers reach only negotiated live attachments, including after adoption",
  async () => {
    const server = await startTerminalServer({ SHELL: "/bin/sh", PS1: "ws$ " });
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const startSession = async () =>
      (await client.client.call("sessions.start", { project, agent: "fake" })).session.id;
    const terminal = await createTerminal(client, { session: await startSession() });
    const other = await createTerminal(client, { session: await startSession() });
    const watcher = await terminalClient();
    await watcher.client.call("terminals.list", { watch: true });
    const older = await terminalClient(false);
    await attach(client, terminal.id, 1);
    await attach(client, terminal.id, 2);
    await attach(watcher, other.id, 1);
    await attach(older, terminal.id, 1);
    const url = "http://localhost:4321/sign-in?from=terminal#continue";
    const pages = (peer: typeof client) =>
      peer.events.flatMap(({ event }) => (event.name === "terminals.openPage" ? [event.data] : []));
    await input(
      client,
      terminal.id,
      "printf 'http://localhost:4321/printed\\n'\rWHALESHARK_TERMINAL_LAUNCH=old xdg-open http://localhost:4321/stale\r",
    );
    await input(client, terminal.id, "python3 -m webbrowser http://localhost:4321\r");
    await client.waitForEvent("terminals.openPage", (data) => data.transfer === 2);
    await client.client.call("terminals.detach", { transfer: 2 });
    // Some shells disable bracketed paste after Enter, leaving escape bytes before the output.
    await input(client, terminal.id, "echo; xdg-open '" + url + "'\r");
    await client.waitForEvent("terminals.openPage", (data) => data.url === url);
    await client.waitForText(1, "\r\n" + url + "\r\n");
    await older.waitForText(1, "\r\n" + url + "\r\n");
    expect(pages(client)).toEqual([
      { terminal: terminal.id, transfer: 1, url: "http://localhost:4321" },
      { terminal: terminal.id, transfer: 2, url: "http://localhost:4321" },
      { terminal: terminal.id, transfer: 1, url },
    ]);
    expect(pages(watcher)).toEqual([]);
    expect(pages(older)).toEqual([]);
    const command = {
      name: "Sign in",
      line: "echo ready; read answer; xdg-open http://localhost:4321/saved",
    };
    await client.client.call("projects.setChoices", { project, commands: [command] });
    const { terminal: saved } = await client.client.call("terminals.create", {
      target: terminal.target,
      command,
      cols: 80,
      rows: 24,
    });
    await attach(client, saved.id, 4, "ready");
    await input(client, saved.id, "go\r");
    await client.waitForEvent("terminals.openPage", (data) => data.transfer === 4);
    expect(pages(client).at(-1)).toEqual({
      terminal: saved.id,
      transfer: 4,
      url: "http://localhost:4321/saved",
    });
    expect(server.stderr()).not.toContain(url);
    await stop(server);
    await startTerminalServer();
    const again = await terminalClient();
    await attach(again, terminal.id, 3, url);
    await input(again, terminal.id, "xdg-open https://example.org/again\r");
    await again.waitForEvent("terminals.openPage", (data) => data.url.endsWith("/again"));
    expect(pages(again)).toEqual([
      { terminal: terminal.id, transfer: 3, url: "https://example.org/again" },
    ]);
  },
);

test.runIf(process.platform === "linux")(
  "a custom browser survives and file arguments reach the original opener",
  async () => {
    const bin = join(root, "openers");
    mkdirSync(bin);
    writeFileSync(join(bin, "xdg-open"), '#!/bin/sh\nprintf "original %s\\n" "$1"\n', {
      mode: 0o755,
    });
    await startTerminalServer({
      SHELL: "/bin/sh",
      PS1: "ws$ ",
      BROWSER: "my-browser",
      PATH: bin + ":" + isolatedEnvironment().PATH,
    });
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const { session } = await client.client.call("sessions.start", { project, agent: "fake" });
    const terminal = await createTerminal(client, { session: session.id });
    await attach(client, terminal.id, 1);
    await input(
      client,
      terminal.id,
      'echo "browser=$BROWSER"\rxdg-open "my file"\rxdg-open mailto:person@example.org\r',
    );
    await client.waitForText(1, "original mailto:person@example.org");
    expect(client.text(1)).toContain("browser=my-browser");
    expect(client.text(1)).toContain("original my file");
    expect(client.events.some(({ event }) => event.name === "terminals.openPage")).toBe(false);
  },
);
