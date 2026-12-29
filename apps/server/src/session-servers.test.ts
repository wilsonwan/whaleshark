import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { errorCode, sessionServersFeature } from "@whaleshark/protocol";
import { agentVariable } from "./agent-programs.ts";
import { MethodError } from "./method-error.ts";
import { SessionServers } from "./session-ports.ts";
import { terminalLaunchVariable, terminalVariable } from "./terminals/host-protocol.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-listeners-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const current = { features: [sessionServersFeature] };
const older = { features: ["session-ports"] };
const mark = `${agentVariable}=a-private-mark`;
const shell = `${terminalLaunchVariable}=other-private-mark\0${terminalVariable}=t-1`;
const session = "first";
const terminal = { id: "t-1", target: { session } };

function fixture() {
  const proc = join(root, "proc");
  const agents = join(root, "agents");
  for (const path of [join(proc, "net"), agents]) mkdirSync(path, { recursive: true });
  const folder = join(root, "work");
  const tables = (...entries: [number, number][]) => {
    const rows = entries.map(
      ([inode, port]) =>
        `0: 0100007F:${port.toString(16)} 00000000:0000 0A 0:0 0:0 0 1000 0 ${inode}`,
    );
    writeFileSync(join(proc, "net", "tcp"), ["header", ...rows].join("\n"));
    writeFileSync(join(proc, "net", "tcp6"), "");
  };
  const path = (pid: number, file: string) => join(proc, String(pid), file);
  const start = (pid: number, time: number) =>
    writeFileSync(
      path(pid, "stat"),
      `${pid} (worker ) process) S 1 ${pid} ${"0 ".repeat(16)}${time} 0`,
    );
  const env = (pid: number, value: string) =>
    writeFileSync(path(pid, "environ"), `SECRET=not-shown\0${value}\0`);
  const listen = (pid: number, from: string, inode: number, cwd = folder) => {
    mkdirSync(path(pid, "fd"), { recursive: true });
    symlinkSync(cwd, path(pid, "cwd"));
    symlinkSync(`socket:[${inode}]`, path(pid, "fd/5"));
    start(pid, 30);
    env(pid, from);
    writeFileSync(path(pid, "cmdline"), "node\0site.js\0--private-argument\0");
  };
  const listenOnIpv6 = (pid: number) => {
    symlinkSync("socket:[2]", path(pid, "fd/6"));
    writeFileSync(
      join(proc, "net", "tcp6"),
      "header\n0: 00000000000000000000000001000000:10E1 0 0A 0:0 0:0 0 1000 0 2",
    );
  };
  const terminate = vi.fn((pid: number) => rmSync(path(pid, ""), { recursive: true }));
  const lookup = vi.fn(async () => folder);
  const control = vi.fn((_id: string) => {});
  const commands: { id: string; text: string }[] = [];
  let enabled = true;
  const options = {
    proc,
    agents,
    folder: lookup,
    enabled: () => enabled,
    checkControl: control,
    terminate,
    reserved: new Set<number>(),
    controlPort(port: number) {
      return this.reserved.has(port);
    },
    background: () => (commands.length ? { agent: 10, commands } : undefined),
  };
  const servers = new SessionServers(options);
  servers.launches.agent(session, 10, "a-private-mark");
  servers.launches.terminal(
    { ...terminal, shellExecutable: "/usr/bin/bash" },
    11,
    "other-private-mark",
  );
  const list = async (id = session, call = current) =>
    (await servers.handlers["ports.list"]({ session: id }, call)).ports;
  const stop = async (stopToken: string, id = session, call = current) =>
    servers.handlers["ports.stop"]({ session: id, stopToken }, call);
  return {
    tables,
    start,
    env,
    listen,
    listenOnIpv6,
    list,
    stop,
    path,
    terminate,
    lookup,
    control,
    agents,
    proc,
    reserved: options.reserved,
    commands,
    enabled(value: boolean) {
      enabled = value;
      if (!value) servers.clear();
    },
  };
}

test("launch marks survive reparenting and a change of folder but never identify a sibling session", async () => {
  const f = fixture();
  f.tables([1, 8080], [2, 4321], [3, 5555], [4, 4343], [5, 9010], [6, 9012]);
  f.listen(20, mark, 1, join(root, "outside"));
  f.listen(21, shell, 2);
  f.listen(22, "", 3);
  f.listen(10, mark, 4);
  f.listen(11, shell, 5);
  f.listen(12, "", 6);
  writeFileSync(join(f.agents, "12"), "{}");
  const ports = await f.list();
  expect(ports).toEqual([
    {
      port: 4321,
      program: "site",
      source: "terminal",
      terminal: "t-1",
      stopToken: expect.any(String),
    },
    { port: 5555, program: "site" },
    { port: 8080, program: "site", source: "agent", stopToken: expect.any(String) },
  ]);
  expect(JSON.stringify(ports)).not.toMatch(/private|not-shown|pid|socket/);
  expect(await f.list("second")).toEqual([{ port: 5555, program: "site" }]);
  expect(await f.list(session, older)).toEqual(
    ports.map(({ port, program }) => ({ port, program })),
  );
  const token = ports[0]!.stopToken!;
  await expect(f.stop(token, "second")).rejects.toMatchObject({ code: errorCode.changed });
  await expect(f.stop(token, session, older)).rejects.toMatchObject({
    code: errorCode.unsupported,
  });
  expect(f.terminate).not.toHaveBeenCalled();
  expect(await f.stop(token)).toEqual({});
  expect(f.terminate.mock.calls).toEqual([[21]]);
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.changed });
  expect((await f.list()).map(({ port }) => port)).toEqual([5555, 8080]);
});

test.each(["start time", "socket", "launch", "holder", "port", "competing socket", "two marks"])(
  "a change of %s cannot redirect a Stop",
  async (change) => {
    const f = fixture();
    f.tables([1, 4321]);
    f.listen(20, mark, 1);
    const token = (await f.list())[0]!.stopToken!;
    expect(token).toBeTruthy();
    if (change === "start time") f.start(20, 31);
    if (change === "launch") f.env(20, shell);
    if (change === "holder") f.listen(21, mark, 1);
    if (change === "two marks") f.env(20, mark + "\0" + shell);
    if (change === "port") f.tables([1, 4322]);
    if (change === "competing socket") {
      f.tables([1, 4321], [2, 4321]);
      f.listen(21, "", 2);
    }
    if (change === "socket") {
      f.tables([2, 4321]);
      rmSync(f.path(20, "fd/5"));
      symlinkSync("socket:[2]", f.path(20, "fd/5"));
    }
    await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.changed });
    expect(f.terminate).not.toHaveBeenCalled();
    if (change === "holder")
      expect(await f.list()).toEqual([{ port: 4321, program: "site", source: "agent" }]);
    if (["competing socket", "two marks"].includes(change))
      expect(await f.list()).toEqual([{ port: 4321, program: "site" }]);
  },
);

test("a known origin without a process start time or a unique socket is open only", async () => {
  const f = fixture();
  f.tables([1, 4321]);
  f.listen(20, shell, 1);
  const token = (await f.list())[0]!.stopToken!;
  const openOnly = [{ port: 4321, program: "site", source: "terminal", terminal: "t-1" }];
  rmSync(f.path(20, "stat"));
  expect(await f.list()).toEqual(openOnly);
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.changed });
  f.start(20, 30);
  f.listenOnIpv6(20);
  expect(await f.list()).toEqual(openOnly);
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.changed });
  expect(f.terminate).not.toHaveBeenCalled();
});

test("a server that replaces the interactive shell is visible but cannot be stopped", async () => {
  const f = fixture();
  f.tables([1, 4321]);
  f.listen(11, shell, 1, join(root, "outside"));
  symlinkSync("/usr/bin/bash", f.path(11, "exe"));
  writeFileSync(f.path(11, "cmdline"), "bash\0");
  expect(await f.list()).toEqual([]);
  rmSync(f.path(11, "exe"));
  symlinkSync("/usr/bin/python3", f.path(11, "exe"));
  writeFileSync(f.path(11, "cmdline"), ["python3", "-m", "http.server", "4321", ""].join("\0"));
  const row = { port: 4321, program: "http.server" };
  expect(await f.list()).toEqual([{ ...row, source: "terminal", terminal: "t-1" }]);
  expect(await f.list(session, older)).toEqual([row]);
  expect(await f.list("second")).toEqual([]);
  expect(f.terminate).not.toHaveBeenCalled();
});

test("permission and identity are checked again immediately before signalling", async () => {
  const f = fixture();
  f.tables([1, 4321]);
  f.listen(20, mark, 1);
  const token = (await f.list())[0]!.stopToken!;
  f.control.mockImplementationOnce(() => {}).mockImplementationOnce(() => f.start(20, 99));
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.changed });
  f.start(20, 30);
  f.control
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() =>
      writeFileSync(
        join(f.proc, "net", "tcp6"),
        "header\n0: 00000000000000000000000001000000:10E1 0 0A 0:0 0:0 0 1000 0 501",
      ),
    );
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.changed });
  f.tables([1, 4321]);
  f.control.mockImplementation(() => {
    throw new MethodError(errorCode.notAllowed, "Read only");
  });
  expect((await f.list())[0]?.stopToken).toBeUndefined();
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.notAllowed });
  expect(f.terminate).not.toHaveBeenCalled();
});

test("a child serving the agent's private address is excluded on every port", async () => {
  const f = fixture();
  f.tables([1, 4321], [2, 8080], [3, 9999]);
  f.listen(20, mark, 1);
  symlinkSync("socket:[3]", f.path(20, "fd/6"));
  f.listen(21, mark, 2);
  const ports = await f.list();
  expect(ports.map(({ port }) => port)).toEqual([4321, 8080, 9999]);
  f.reserved.add(4321);
  expect(await f.list()).toMatchObject([{ port: 8080, source: "agent" }]);
  expect(await f.list(session, older)).toEqual([{ port: 8080, program: "site" }]);
  for (const at of [0, 2])
    await expect(f.stop(ports[at]!.stopToken!)).rejects.toMatchObject({ code: errorCode.changed });
  expect(f.terminate).not.toHaveBeenCalled();
});

test("a control port registered at the final permission check protects the other ports too", async () => {
  const f = fixture();
  f.tables([1, 4321], [2, 8080]);
  f.listen(20, mark, 1);
  symlinkSync("socket:[2]", f.path(20, "fd/6"));
  const token = (await f.list())[0]!.stopToken!;
  f.control
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {
      f.reserved.add(8080);
    });
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.changed });
  expect(f.terminate).not.toHaveBeenCalled();
  expect(await f.list()).toEqual([]);
});

function backgroundServer() {
  const f = fixture();
  f.tables([1, 4321]);
  f.listen(20, mark, 1);
  f.commands.push({ id: "dev", text: "pnpm dev" });
  writeFileSync(f.path(20, "stat"), `20 (site) S 19 20 ${"0 ".repeat(16)}30 0`);
  mkdirSync(f.path(19, ""));
  f.env(19, mark);
  writeFileSync(f.path(19, "stat"), "19 (runner) S 10 19");
  writeFileSync(f.path(19, "cmdline"), "bash\0-c\0pnpm dev\0");
  return f;
}

test("one command listening on IPv4 and IPv6 keeps its background ID without a Stop", async () => {
  const f = backgroundServer();
  f.listenOnIpv6(20);
  const row = { port: 4321, program: "site", background: "dev" };
  expect(await f.list()).toEqual([{ ...row, source: "agent" }]);
  rmSync(f.path(19, ""), { recursive: true });
  f.start(20, 30);
  expect(await f.list(session, older)).toEqual([row]);
  f.listen(21, mark, 2);
  expect(await f.list()).toEqual([{ port: 4321, program: "site", source: "agent" }]);
});

test("a definite background command stays with the same listener when its runner exits", async () => {
  const f = backgroundServer();
  expect(await f.list()).toMatchObject([{ port: 4321, source: "agent", background: "dev" }]);
  rmSync(f.path(19, ""), { recursive: true });
  f.start(20, 30);
  expect(await f.list()).toMatchObject([{ port: 4321, background: "dev" }]);
  f.commands.length = 0;
  expect((await f.list())[0]).not.toHaveProperty("background");
  f.commands.push({ id: "other", text: "pnpm dev" });
  expect((await f.list())[0]).not.toHaveProperty("background");
});

test("disabling discovery cancels an outstanding result and skips lookups for all clients", async () => {
  const f = fixture();
  f.tables([1, 4321]);
  f.listen(20, shell, 1);
  const token = (await f.list())[0]!.stopToken!;
  const pending = f.list();
  f.enabled(false);
  expect(await pending).toEqual([]);
  expect(await f.list()).toEqual([]);
  expect(await f.list(session, older)).toEqual([]);
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.notAllowed });
  expect(f.lookup).toHaveBeenCalledTimes(2);
  f.enabled(true);
  await expect(f.stop(token)).rejects.toMatchObject({ code: errorCode.changed });
  expect((await f.list())[0]?.stopToken).not.toEqual(token);
  expect(f.terminate).not.toHaveBeenCalled();
});

test("the original process must actually exit and a pending stop cannot be repeated", async () => {
  const f = fixture();
  f.tables([1, 4321], [2, 9911]);
  f.listen(20, shell, 1);
  symlinkSync("socket:[2]", f.path(20, "fd/6"));
  const ports = await f.list();
  const token = ports[0]!.stopToken!;
  f.terminate.mockImplementationOnce(() => {});
  const first = f.stop(token);
  await expect(f.stop(token)).rejects.toThrow(/already stopping/);
  await expect.poll(() => f.terminate.mock.calls.length).toBe(1);
  await expect(f.stop(ports[1]!.stopToken!)).rejects.toThrow(/already stopping/);
  await expect(first).rejects.toThrow(/still running/);
  expect(f.terminate.mock.calls).toEqual([[20]]);
  await f.stop(token);
  expect(f.terminate.mock.calls).toEqual([[20], [20]]);
});

test("a missing host facility, a broken lookup and a successful empty list are distinct", async () => {
  const f = fixture();
  f.tables();
  expect(await f.list()).toEqual([]);
  rmSync(join(f.proc, "net", "tcp"));
  await expect(f.list()).rejects.toMatchObject({ code: errorCode.internal });
  rmSync(f.proc, { recursive: true });
  await expect(f.list()).rejects.toMatchObject({ code: errorCode.unsupported });
  expect(await f.list(session, older)).toEqual([]);
});
