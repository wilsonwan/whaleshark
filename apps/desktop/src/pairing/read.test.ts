import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { fakeSpawn, temporaryFolder, trackedSpawn, until } from "../ssh/test-support";
import { readPairing } from "./read";

const tail = "100.101.102.103";
const lan = "192.168.1.20";
const key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
const status = JSON.stringify({
  BackendState: "Running",
  Self: { TailscaleIPs: ["100.99.1.2", tail] },
  Peer: { "other.test": { Email: "person@example.com" } },
});
let root: string;
let remove: () => Promise<void>;
let env: NodeJS.ProcessEnv;
let controller: AbortController;
function interfaces(...ips: string[]) {
  vi.spyOn(os, "networkInterfaces").mockReturnValue({
    eth0: ips.map((address) => ({ address, internal: false }) as os.NetworkInterfaceInfo),
  });
}
function script(name: string, body: string) {
  fs.writeFileSync(
    join(root, name),
    `#!/bin/sh
printf '%s\\n' "$0 $*" >> "$HOME/calls"
${body}
`,
    { mode: 0o700 },
  );
}
beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
  env = { PATH: `::relative:.:/absent:${root}`, HOME: root };
  controller = new AbortController();
  vi.spyOn(os, "hostname").mockReturnValue("studio.test");
  vi.spyOn(os, "userInfo").mockReturnValue({ username: "sam" } as os.UserInfo<string>);
  interfaces(tail, lan);
  script("ssh-keyscan", `printf '%s %s\\n' "$7" '${key}'`);
});
afterEach(async () => {
  controller.abort();
  vi.useRealTimers();
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  await remove();
});
const read = () => readPairing(22, controller.signal, env);
const calls = () => fs.readFileSync(join(root, "calls"), "utf8").trim().split("\n");

test("only local addresses are asked, by absolute path, without revealing the rest of status", async () => {
  script("tailscale", `echo '${status}'`);
  const error = vi.spyOn(console, "error");
  const log = vi.spyOn(console, "log");
  const result = await read();
  expect(calls().sort()).toEqual([
    ...[tail, lan].map((ip) => `${root}/ssh-keyscan -T 5 -p 22 -t ed25519,ecdsa,rsa ${ip}`),
    `${root}/tailscale status --json --peers=false`,
  ]);
  expect(result).toMatchObject({
    kind: "code",
    name: "studio",
    addresses: [
      { address: tail, tailnet: true },
      { address: lan, tailnet: false },
    ],
  });
  expect(JSON.stringify([result, log.mock.calls, error.mock.calls])).not.toMatch(
    /other.test|person@|100\.99\.1\.2/,
  );
});

test("no user, address or executable gives its own outcome", async () => {
  vi.spyOn(os, "userInfo").mockReturnValueOnce({ username: "Bad" } as os.UserInfo<string>);
  expect(await read()).toEqual({ kind: "invalid-user" });
  interfaces(tail);
  expect(await read()).toEqual({ kind: "no-address" });
  env.PATH = `:.::${relative(process.cwd(), root)}`;
  expect(await read()).toEqual({ kind: "missing" });
  expect(fs.existsSync(join(root, "calls"))).toBe(false);
});

test("the only file opened is the bounded route table, and it can be absent", async () => {
  const unexpected = () => {
    throw new Error("unexpected file access");
  };
  const asyncReads = [
    vi.spyOn(fs.promises, "readFile").mockImplementation(unexpected),
    vi.spyOn(fs.promises, "open").mockImplementation(unexpected),
    vi.spyOn(fs, "open").mockImplementation(unexpected),
    vi.spyOn(fs, "readFile").mockImplementation(unexpected),
    vi.spyOn(fs, "createReadStream").mockImplementation(unexpected),
  ];
  const open = vi.spyOn(fs, "openSync").mockImplementation(() => 123);
  const readFile = vi.spyOn(fs, "readFileSync").mockImplementation(unexpected);
  const close = vi.spyOn(fs, "closeSync").mockImplementation(() => {});
  const readBytes = vi.spyOn(fs, "readSync").mockReturnValue(0);
  syncBuiltinESMExports();
  expect(await read()).toMatchObject({ kind: "code", addresses: [{ address: lan }] });
  expect(open.mock.calls).toEqual([["/proc/net/route", "r"]]);
  expect(readBytes.mock.calls[0]![1]).toHaveLength(65536);
  expect(close).toHaveBeenCalledWith(123);
  expect(readFile).not.toHaveBeenCalled();
  for (const method of asyncReads) expect(method).not.toHaveBeenCalled();
  open.mockImplementation(() => {
    throw new Error("absent");
  });
  expect(await read()).toMatchObject({ kind: "code" });
});

test("only complete status up to 1 MiB is used, missing or invalid status still pairs on LAN", async () => {
  expect(await read()).toMatchObject({ addresses: [{ address: lan }] });
  script("tailscale", '/bin/cat "$HOME/result"');
  for (const [data, count] of [
    [status.padEnd(1024 * 1024), 2],
    [status.padEnd(1024 * 1024 + 1), 1],
    ["broken", 1],
  ] as const) {
    fs.writeFileSync(join(root, "result"), data);
    const reply = await read();
    expect(reply.kind === "code" && reply.addresses.length).toBe(count);
  }
});

test("eight concurrent scans, first four answers by priority, only the first 64 KiB", async () => {
  const ips = Array.from({ length: 9 }, (_, i) => `10.0.0.${i + 1}`);
  interfaces(...ips);
  const { spawn, spawned } = fakeSpawn();
  const result = readPairing(2222, controller.signal, env, spawn);
  expect(spawned.map((s) => s.args[6])).toEqual(ips.slice(0, 8));
  for (const { args, child } of spawned.reverse()) {
    expect(args.slice(0, 6)).toEqual(["-T", "5", "-p", "2222", "-t", "ed25519,ecdsa,rsa"]);
    const line = `[${args[6]}]:2222 ${key}\n`;
    if (args[6] === ips[0]) child.out(" ".repeat(65536) + line);
    else if (args[6] !== ips[1]) child.out(line.padStart(65536));
    child.end(0);
  }
  const code = await result;
  expect(code.kind === "code" && code.addresses.map((a) => a.address)).toEqual(ips.slice(2, 6));
});

test("timeouts stop the stand-ins after five and ten seconds", async () => {
  vi.useFakeTimers();
  script("tailscale", "exit 1");
  const { spawn, spawned } = fakeSpawn();
  const started = vi.fn(() => performance.now());
  const result = readPairing(22, controller.signal, env, spawn, started);
  await vi.advanceTimersByTimeAsync(4999);
  expect(started).not.toHaveBeenCalled();
  expect(spawned[0]!.child.signals).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(spawned[0]!.child.signals).toEqual(["SIGKILL"]);
  expect(spawned[1]!.args[6]).toBe(lan);
  expect(started.mock.results).toEqual([{ type: "return", value: 5000 }]);
  await vi.advanceTimersByTimeAsync(9999);
  expect(spawned[1]!.child.signals).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(spawned[1]!.child.signals).toEqual(["SIGKILL"]);
  expect(await result).toMatchObject({ kind: "no-answer" });
});

test.each([true, false])(
  "closing during status or scans kills all children (status %s)",
  async (statusRunning) => {
    interfaces(lan, "10.0.0.2");
    if (statusRunning) script("tailscale", "exit 1");
    const { spawn, spawned } = fakeSpawn();
    const result = readPairing(22, controller.signal, env, spawn);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(spawned).toHaveLength(statusRunning ? 1 : 2);
    for (const { child } of spawned) expect(child.signals).toEqual(["SIGKILL"]);
  },
);

test("discard a line cut through a key at 64 KiB and keep earlier complete answers", async () => {
  interfaces(lan, "10.0.0.2");
  const { spawn, spawned } = fakeSpawn();
  const result = readPairing(22, controller.signal, env, spawn);
  for (const { child, args } of spawned) {
    const line = args[6] + " " + key;
    child.err(line + "\n");
    const beginning = args[6] === lan ? "" : line + "\n";
    child.out(
      beginning + "#".repeat(65535 - beginning.length - line.length) + "\n" + line + "AAAA\n",
    );
    child.end(0);
  }
  expect(await result).toMatchObject({ kind: "code", addresses: [{ address: "10.0.0.2" }] });
});

test("a hanging executable is killed on the timeout", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  script("ssh-keyscan", `exec "${process.execPath}" -e 'setInterval(()=>{},1000)'`);
  const tracked = trackedSpawn();
  try {
    const result = readPairing(22, controller.signal, env, tracked.spawn);
    await until(() => fs.existsSync(join(root, "calls")), "keyscan to start");
    const child = tracked.last();
    await vi.advanceTimersByTimeAsync(9999);
    expect(child.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ kind: "no-answer" });
    await until(() => child.signalCode === "SIGKILL", "keyscan to exit");
  } finally {
    tracked.killAll();
  }
});

test("an executable in the working directory is never taken from an empty or relative PATH entry", async () => {
  const cwd = process.cwd();
  try {
    process.chdir(root);
    for (const path of ["", ":", ".", "./"]) {
      env.PATH = path;
      expect(await read()).toEqual({ kind: "missing" });
    }
    expect(fs.existsSync(join(root, "calls"))).toBe(false);
  } finally {
    process.chdir(cwd);
  }
});

test("run both programs without a shell and ignore a failed status even if it printed addresses", async () => {
  script("tailscale", "exit 1");
  const { spawn, spawned } = fakeSpawn();
  const result = readPairing(65535, controller.signal, env, spawn);
  const statusProcess = spawned[0]!;
  expect(statusProcess.command).toBe(join(root, "tailscale"));
  statusProcess.child.out(status);
  statusProcess.child.end(1);
  await Promise.resolve();
  for (const { child, args } of spawned.slice(1)) {
    child.out(`[${args[6]}]:65535 ${key}\n`);
    child.end(0);
  }
  expect(spawned.map((s) => s.command)).toEqual([
    join(root, "tailscale"),
    join(root, "ssh-keyscan"),
  ]);
  for (const { options } of spawned) expect(options?.shell).toBeFalsy();
  expect(spawned[1]!.args).toEqual(["-T", "5", "-p", "65535", "-t", "ed25519,ecdsa,rsa", lan]);
  expect(await result).toMatchObject({
    kind: "code",
    addresses: [{ address: lan }],
    text: expect.stringContaining(" 65535 "),
  });
});
