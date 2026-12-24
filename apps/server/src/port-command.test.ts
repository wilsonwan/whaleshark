import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { commandOf, runsCommand } from "./port-command.ts";
import { listSessionPorts } from "./session-ports.ts";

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
});

test.runIf(process.platform === "linux")("the port of a real command names it", async () => {
  const command = `node -e 'require("node:http").createServer().listen(0, "127.0.0.1", function () { console.log(this.address().port) })'; true`;
  const child = spawn("bash", ["-c", command], { cwd: home, detached: true });
  try {
    const [port] = (await once(child.stdout, "data")) as [Buffer];
    const search = { folder: home, agents: join(home, "none") };
    const background = { agent: globalThis.process.pid, commands: [{ id: "web", text: command }] };
    expect(await listSessionPorts({ ...search, background })).toMatchObject([
      { port: Number(port), background: "web" },
    ]);
    expect((await listSessionPorts(search))[0]).not.toHaveProperty("background");
  } finally {
    globalThis.process.kill(-child.pid!, "SIGKILL");
    await once(child, "exit");
  }
});
