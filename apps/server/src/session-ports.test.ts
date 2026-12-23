import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { listeningPorts, listSessionPorts, programName } from "./session-ports.ts";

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
    const [port] = await once(child.stdout, "data");
    expect(await listSessionPorts({ folder: link, agents })).toEqual([
      { port: Number(port), program: "shop" },
    ]);
  } finally {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
});
