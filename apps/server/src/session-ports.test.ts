import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, maxSessionPorts } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { listeningPorts, listSessionPorts, programName } from "./session-ports.ts";
import { folder as projectFolder, refusal } from "./test-session-server.ts";
import { withTimeout } from "./test-support.ts";
import { listeningPort } from "./test-processes.ts";
import {
  addProject,
  createTerminal,
  input,
  startTerminalServer,
  terminalClient,
  useTerminalServers,
} from "./terminals/test-terminal-server.ts";

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "whaleshark-session-ports-")));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const row = (local: string, inode: number, state = "0A") =>
  `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0 100 0 0 10 0`;
const table = (...rows: string[]) =>
  ["  sl  local_address rem_address   st", ...rows, ""].join("\n");

function search() {
  const proc = join(home, "proc");
  const agents = join(home, "agents");
  const folder = join(home, "work");
  for (const path of [join(proc, "net"), agents, folder]) mkdirSync(path, { recursive: true });
  return {
    folder,
    agents,
    proc,
    tables: (four: string, six = "") => {
      writeFileSync(join(proc, "net", "tcp"), four);
      writeFileSync(join(proc, "net", "tcp6"), six);
    },
    process: (pid: number, cwd: string, command: string[], ...inodes: number[]) => {
      const fds = join(proc, String(pid), "fd");
      mkdirSync(fds, { recursive: true });
      symlinkSync(cwd, join(proc, String(pid), "cwd"));
      symlinkSync("/dev/null", join(fds, "0"));
      inodes.forEach((inode, i) => symlinkSync(`socket:[${inode}]`, join(fds, String(i + 3))));
      writeFileSync(join(proc, String(pid), "cmdline"), command.join("\0") + "\0");
    },
  };
}

test("only sockets that listen where a stream connects count", () => {
  const ports = listeningPorts(
    table(
      row("0100007F:1435", 1),
      row("00000000:1F40", 2),
      row("0100A8C0:1F41", 3),
      row("0100007F:1F42", 4, "01"),
      row("00000000000000000000000001000000:0BB8", 5),
      row("0000000000000000FFFF00000100007F:0BB9", 6),
      row("000080FE00000000FF005450000000FE:0BBA", 7),
    ),
  );
  expect([...ports]).toEqual([
    ["1", 5173],
    ["2", 8000],
    ["5", 3000],
    ["6", 3001],
  ]);
});

test("a program is named by what it runs", () => {
  const name = (...command: string[]) => programName(command.join("\0") + "\0");
  expect(name("/usr/bin/node", "--inspect", "/work/node_modules/.bin/vite", "--host")).toBe("vite");
  expect(name("node", "server/index.js")).toBe("index");
  expect(name("python3.13", "-m", "http.server", "8000")).toBe("http.server");
  expect(name("/work/target/debug/shop", "serve")).toBe("shop");
  expect(name("next-server (v16.1.0)")).toBe("next-server");
  expect(name("node")).toBe("node");
  expect(name("node", "-e", "private()", "argument")).toBe("node");
  expect(name("sh", "-c", "private")).toBe("sh");
  expect(name("python3", "-c", "private")).toBe("python3");
  expect(name("node", "--require", "private", "server.js")).toBe("node");
  expect(name("a".repeat(63) + "🐋x")).toBe("a".repeat(63) + "🐋");
  expect(name("a\u001b[31m" + "b".repeat(100))).toBe("a[31m" + "b".repeat(59));
  expect(programName("")).toBeUndefined();
});

test("it lists the ports of programs that work in the folder, once each and by number", async () => {
  const { folder, agents, proc, tables, process } = search();
  tables(
    table(row("0100007F:1435", 1), row("00000000:1F40", 2), row("0100007F:2328", 3)),
    table(row("00000000000000000000000000000000:1F40", 4), row("0".repeat(32) + ":0BB8", 5)),
  );
  process(20, folder, ["node", "vite.js"], 1);
  process(21, join(folder, "api"), ["/bin/shop"], 2, 4);
  process(22, join(folder, "api"), ["/bin/shop"], 2);
  process(23, folder + "-other", ["/bin/other"], 3);
  process(24, folder, ["/bin/agent"], 5);
  process(25, folder, ["/bin/quiet"]);
  writeFileSync(join(agents, "24"), "{}");
  expect(await listSessionPorts({ folder, agents, proc })).toEqual([
    { port: 5173, program: "vite" },
    { port: 8000, program: "shop" },
  ]);
});

test("an unsorted set of listeners yields only the first fifty ports in order", async () => {
  const { folder, proc, agents, tables, process } = search();
  const inodes = Array.from({ length: 55 }, (_, i) => 55 - i);
  tables(table(...inodes.map((id) => row(`0100007F:${(8000 + id).toString(16)}`, id))));
  process(12, folder, ["web"], ...inodes);
  expect((await listSessionPorts({ folder, agents, proc })).map(({ port }) => port)).toEqual(
    Array.from({ length: maxSessionPorts }, (_, i) => 8001 + i),
  );
});

test("a computer without /proc has no ports to offer", async () => {
  const { folder, agents } = search();
  expect(await listSessionPorts({ folder, agents, proc: join(home, "none") })).toEqual([]);
});

test.runIf(process.platform === "linux")("it finds a program that really listens", async () => {
  const { folder, agents } = search();
  const link = join(home, "link");
  symlinkSync(folder, link);
  writeFileSync(
    join(folder, "shop.cjs"),
    'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => console.log(s.address().port));',
  );
  const child = spawn(process.execPath, ["shop.cjs"], { cwd: folder });
  try {
    const port = await listeningPort(child);
    expect(await listSessionPorts({ folder: link, agents })).toEqual([{ port, program: "shop" }]);
  } finally {
    if (child.kill("SIGKILL")) await once(child, "exit");
  }
});

describe.runIf(process.platform === "linux")("servers in a session terminal", () => {
  useTerminalServers();

  test("stopping a listener through its runner leaves the prompt, output and other work intact", async () => {
    await startTerminalServer({ SHELL: "/bin/bash", WHALESHARK_TERMINAL_HOST: "detached" });
    const client = await terminalClient();
    const api = client.client;
    const project = await addProject(client, projectFolder);
    const start = async () =>
      (await api.call("sessions.start", { project, agent: "fake" })).session.id;
    const session = await start();
    const second = await start();
    const list = async (id = session) => (await api.call("ports.list", { session: id })).ports;
    await api.call("terminals.list", { watch: true });
    const terminal = await createTerminal(client, { session });
    expect(terminal).not.toHaveProperty("shellPid");
    expect(terminal).not.toHaveProperty("shellExecutable");
    expect(terminal).not.toHaveProperty("launchMark");
    await api.call("terminals.attach", { terminal: terminal.id, transfer: 1 });
    writeFileSync(
      join(projectFolder, "runner.cjs"),
      'require("node:child_process").spawnSync(process.execPath, ["page.cjs"], {stdio:"inherit"});',
    );
    writeFileSync(
      join(projectFolder, "page.cjs"),
      `
      const {createServer} = require("node:net");
      createServer().listen(4321, "127.0.0.1", () => {
        createServer().listen(0, "127.0.0.1", () => console.log("Serving two pages"));
      });
    `,
    );
    expect(await list()).toEqual([]);
    await input(
      client,
      terminal.id,
      `sleep 120 & other=$!; ${JSON.stringify(process.execPath)} runner.cjs\r`,
    );
    await client.waitForText(1, "Serving two pages");
    await expect
      .poll(() => list(), { timeout: 10_000 })
      .toMatchObject([
        {
          port: 4321,
          program: "page",
          source: "terminal",
          terminal: terminal.id,
          stopToken: expect.any(String),
        },
        {
          program: "page",
          source: "terminal",
          terminal: terminal.id,
          stopToken: expect.any(String),
        },
      ]);
    await client.waitForEvent(
      "terminals.changed",
      ({ terminal: t }) => t.id === terminal.id && t.foreground === "runner",
    );
    expect(await list(second)).toEqual([]);
    await api.call("settings.update", { discoverSessionPorts: false });
    expect(await list()).toEqual([]);
    await api.call("settings.update", {
      discoverSessionPorts: true,
      allowPortForwardStreams: false,
    });
    const stopToken = (await list()).find((row) => row.port === 4321)!.stopToken!;
    await withTimeout(
      api
        .call("ports.stop", { session, stopToken })
        .then(() => list())
        .then((ports) => {
          expect(ports).toEqual([]);
        }),
      2000,
      "both ports to close",
    );
    expect((await refusal(api.call("ports.stop", { session, stopToken }))).code).toBe(
      errorCode.changed,
    );
    await input(client, terminal.id, 'kill -0 "$other" && printf "shell-%s\\n" alive\r');
    await client.waitForText(1, "shell-alive");
    expect(client.text(1)).toContain("Serving two pages");
    await expect
      .poll(async () => {
        const { terminals } = await api.call("terminals.list", { target: { session } });
        return terminals.map(({ id, state, foreground }) => ({ id, state, foreground }));
      })
      .toEqual([{ id: terminal.id, state: "running", foreground: undefined }]);
    await input(client, terminal.id, `exec ${JSON.stringify(process.execPath)} page.cjs\r`);
    await client.waitForEvent(
      "terminals.changed",
      ({ terminal: t }) => t.id === terminal.id && t.foreground === "page",
    );
    const page = { program: "page", source: "terminal", terminal: terminal.id };
    await expect
      .poll(() => list(), { timeout: 10_000 })
      .toEqual([
        { ...page, port: 4321 },
        { ...page, port: expect.any(Number) },
      ]);
    expect(await list(second)).toEqual([]);
  }, 60_000);
});
