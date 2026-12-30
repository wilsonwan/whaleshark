import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { foregroundProgram, runsProgram } from "./foreground.ts";
import {
  addProject,
  attach,
  createTerminal,
  input,
  startTerminalServer,
  terminalClient,
  useTerminalServers,
} from "./test-terminal-server.ts";
import { folder } from "../test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });

useTerminalServers();

let proc: string;
beforeEach(() => {
  proc = mkdtempSync(join(tmpdir(), "whaleshark-proc-"));
});
afterEach(() => rmSync(proc, { recursive: true, force: true }));

function process(pid: number, parent: number, foreground: number, name = "sh") {
  mkdirSync(join(proc, String(pid)));
  writeFileSync(
    join(proc, String(pid), "stat"),
    `${pid} (${name}) S ${parent} ${pid} ${pid} 34816 ${foreground} 4194304 0`,
  );
}

test("a shell of the host with another group in front runs a program", async () => {
  process(10, 1, -1, "host");
  process(20, 10, 20, "odd) name (");
  process(30, 1, 31);
  expect(await runsProgram(10, proc)).toBe(false);
  process(40, 10, 41, "odd) name (");
  expect(await runsProgram(10, proc)).toBe(true);
});

test("without /proc it cannot tell", async () => {
  expect(await runsProgram(10, join(proc, "missing"))).toBeUndefined();
});

test("only a different foreground group in the same terminal session supplies a program name", async () => {
  process(20, 10, 20, "shell ) with spaces");
  process(21, 20, 21);
  writeFileSync(join(proc, "21", "cmdline"), "python3\0-m\0http.server\0--secret\0");
  expect(await foregroundProgram(20, proc)).toBeUndefined();
  writeFileSync(join(proc, "20", "stat"), "20 (a ) b) S 10 20 20 34816 21 0");
  expect(await foregroundProgram(20, proc)).toBeUndefined();
  writeFileSync(join(proc, "21", "stat"), "21 (python3) S 20 21 20 34816 21 0");
  expect(await foregroundProgram(20, proc)).toBe("http.server");
  rmSync(join(proc, "21", "cmdline"));
  expect(await foregroundProgram(20, proc)).toBeUndefined();
});

test("a foreground pipeline keeps running after its group leader exits", async () => {
  process(20, 10, 21);
  process(22, 20, 21);
  writeFileSync(join(proc, "22", "cmdline"), ["sleep", "60", ""].join("\0"));
  const stat = join(proc, "22", "stat");
  writeFileSync(stat, "22 (sleep) S 20 21 30 34816 21 0");
  expect(await foregroundProgram(20, proc)).toBeUndefined();
  writeFileSync(stat, "22 (sleep) S 20 21 20 34816 21 0");
  expect(await foregroundProgram(20, proc)).toBe("sleep");
  const task = join(proc, "20", "task", "20");
  mkdirSync(task, { recursive: true });
  writeFileSync(join(task, "children"), "22 ");
  expect(await foregroundProgram(20, proc)).toBe("sleep");
  writeFileSync(stat, "22 (sleep) Z 20 21 20 34816 21 0");
  expect(await foregroundProgram(20, proc)).toBeUndefined();
});

test("exec replaces the prompt with a program in the shell's own group", async () => {
  process(20, 10, 20);
  const executable = join(proc, "20", "exe");
  symlinkSync("/usr/bin/bash", executable);
  writeFileSync(join(proc, "20", "cmdline"), "bash\0");
  expect(await foregroundProgram(20, proc, "/usr/bin/bash")).toBeUndefined();
  rmSync(executable);
  symlinkSync("/usr/bin/python3", executable);
  writeFileSync(
    join(proc, "20", "cmdline"),
    ["python3", "-m", "http.server", "4321", ""].join("\0"),
  );
  expect(await foregroundProgram(20, proc, "/usr/bin/bash")).toBe("http.server");
});

test("the server is busy while a program runs in a terminal, and not at its prompt", async () => {
  await startTerminalServer({ SHELL: "/bin/bash" });
  const client = await terminalClient();
  const busy = async () => (await client.client.call("server.activity", {})).busy;
  expect(await busy()).toBe(false);
  const project = await addProject(client, folder);
  const { id } = await createTerminal(client, { project });
  await attach(client, id, 1, "$ ");
  expect(await busy()).toBe(false);
  await input(client, id, "sleep 60\r");
  await expect.poll(busy).toBe(true);
  await input(client, id, "\u0003");
  await expect.poll(busy).toBe(false);
});
