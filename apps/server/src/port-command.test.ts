import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { sessionServersFeature } from "@whaleshark/protocol";
import { startAgentProcess } from "./agent-process.ts";
import { commandOf, runsCommand } from "./port-command.ts";
import { listSessionPorts, SessionServers } from "./session-ports.ts";
import { endProcessesWith, listeningPort } from "./test-processes.ts";
import { withTimeout } from "./test-support.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "whaleshark-port-command-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("a command is known as its shell, as the program itself, and not by a part of it", () => {
  const runs = (command: string, ...argv: string[]) => runsCommand(argv, command);
  expect(runs("pnpm dev", "/bin/bash", "-lc", "pnpm dev")).toBe(true);
  expect(runs("pnpm dev", "/bin/bash", "-c", "source /x && eval 'pnpm dev' < /dev/null")).toBe(
    true,
  );
  expect(runs("echo 'a'", "bash", "-c", `eval 'echo '"'"'a'"'"''`)).toBe(true);
  expect(runs("python3 -m http.server 8000", "python3", "-m", "http.server", "8000")).toBe(true);
  expect(runs("pnpm dev", "/usr/bin/node", "/usr/bin/pnpm", "dev")).toBe(true);
  expect(runs("npm run dev", "npm run dev")).toBe(true);
  expect(runs("pnpm dev", "/bin/sh", "-l", "-c", "pnpm dev")).toBe(true);
  expect(runs("pnpm dev", "node", "site.js", "--label", "pnpm dev")).toBe(false);
  expect(runs("pnpm dev", "sh", "-c", "serve", "pnpm dev")).toBe(false);
  expect(runs("pnpm dev", "bash", "server.sh", "-c", "pnpm dev")).toBe(false);
  expect(runs("pnpm dev", "/bin/bash", "-lc", "pnpm dev --port 3000")).toBe(false);
  expect(runs("vite", "node", "server.js")).toBe(false);
});

test("a port belongs to the one command above it and below the agent", async () => {
  const process = (pid: number, parent: number, ...argv: string[]) => {
    mkdirSync(join(home, String(pid)));
    writeFileSync(join(home, String(pid), "stat"), `${pid} (a) b) S ${parent} 1 1 0`);
    writeFileSync(join(home, String(pid), "cmdline"), argv.join("\0") + "\0");
  };
  process(10, 1, "agent");
  process(11, 10, "bash", "-c", "pnpm dev");
  process(12, 11, "node", "vite.js");
  process(13, 10, "tool-server");
  process(14, 1, "bash", "-c", "pnpm dev");
  const commands = [
    { id: "dev", text: "pnpm dev" },
    { id: "test", text: "pnpm test" },
  ];
  expect(await commandOf(12, 10, commands, home)).toBe("dev");
  expect(await commandOf(13, 10, commands, home)).toBeUndefined();
  expect(await commandOf(14, 10, commands, home)).toBeUndefined();
  expect(await commandOf(99, 10, commands, home)).toBeUndefined();
  const twice = [...commands, { id: "again", text: "pnpm dev" }];
  expect(await commandOf(12, 10, twice, home)).toBeUndefined();
  const mark = "WHALESHARK_AGENT=from-agent";
  writeFileSync(join(home, "14", "environ"), mark + "\0");
  process(15, 14, "node", "vite.js");
  expect(await commandOf(15, 10, commands, home, mark)).toBe("dev");
  expect(await commandOf(15, 10, twice, home, mark)).toBeUndefined();
  expect(await commandOf(15, 10, commands, home, "another")).toBeUndefined();
});

test.runIf(process.platform === "linux")("the port of a real command names it", async () => {
  const command = `node -e 'require("node:http").createServer().listen(0, "127.0.0.1", function () { console.log(this.address().port) })'; true`;
  const child = spawn("bash", ["-c", command], { cwd: home, detached: true });
  try {
    const port = await listeningPort(child);
    const search = { folder: home, agents: join(home, "none") };
    const background = { agent: globalThis.process.pid, commands: [{ id: "web", text: command }] };
    expect(await listSessionPorts({ ...search, background })).toMatchObject([
      { port, background: "web" },
    ]);
    expect((await listSessionPorts(search))[0]).not.toHaveProperty("background");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      globalThis.process.kill(-child.pid!, "SIGKILL");
      await once(child, "exit");
    }
  }
});

test.runIf(process.platform === "linux")(
  "a detached server is still the agent's after the agent exits",
  async () => {
    const session = "one";
    const servers = new SessionServers({
      agents: join(home, "agents"),
      enabled: () => true,
      folder: async () => home,
      background: () => undefined,
      checkControl() {},
    });
    const call = { features: [sessionServersFeature] };
    const list = async () => (await servers.handlers["ports.list"]({ session }, call)).ports;
    const status = join(home, "status");
    writeFileSync(
      join(home, "site.cjs"),
      `
    const report = (text) => require("node:fs").writeFileSync("status", text);
    const server = require("node:net").createServer();
    server.on("error", (error) => report(error.message));
    server.listen(0, "127.0.0.1", () => report(String(server.address().port)));
  `,
    );
    let exited!: (code: number | null) => void;
    const exit = new Promise<number | null>((resolve) => {
      exited = resolve;
    });
    const agent = await startAgentProcess({
      command: process.execPath,
      args: [
        "-e",
        'require("node:child_process").spawn(process.execPath, ["site.cjs"], { detached: true, stdio: "ignore" }).unref();',
      ],
      folder: home,
      sessionId: session,
      env: { TEST_FOLDER: home },
      log() {},
      rawLog() {},
      onOutput() {},
      onExit: ({ code }) => exited(code),
      processes: {
        add(pid, mark) {
          if (mark) servers.launches.agent(session, pid, mark);
        },
        remove() {},
      },
    });
    try {
      expect(await withTimeout(exit, 5000, "the agent to finish")).toBe(0);
      await expect.poll(() => existsSync(status)).toBe(true);
      const port = readFileSync(status, "utf8");
      expect(port).toMatch(/^\d+$/);
      await expect
        .poll(() => list(), { timeout: 10_000 })
        .toEqual([
          { source: "agent", program: "site", port: Number(port), stopToken: expect.any(String) },
        ]);
      const stopToken = (await list())[0]!.stopToken!;
      await withTimeout(
        servers.handlers["ports.stop"]({ session, stopToken }, call),
        2000,
        "the listener to stop",
      );
      expect(await list()).toEqual([]);
    } finally {
      await agent.close();
      await endProcessesWith(home);
    }
  },
  30_000,
);
