import { tailnetHint } from "./tailnet";
import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import { checkEntry } from "./entry";
import { sshArguments, sshEnvironment, remoteCommand } from "./command";
import { sshLinks } from "./link";
import { OpenSshGate } from "./openssh";
import { MachineStore, maxStoreBytes } from "./store";
import { entry, fakeSpawn, temporaryFolder, type Spawned } from "./test-support";

const system = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
const fallback = "D:\\Programs Here\\OpenSSH\\ssh.exe";
const env = {
  systemRoot: "C:/Windows",
  PROGRAMFILES: "D:/Programs Here",
  Path: ";.;relative;C:drive;\\root;\\\\server\\share;\\\\?\\C:\\device;C:/HERE/sub/..;c:/here/;C:/HERE.;C:/here ;D:/Programs Here/OpenSSH;c:/Windows/System32/OpenSSH/;E:/bin;",
  SSH_AUTH_SOCK: "keep",
  sSh_aSkPaSs: "old",
  Ssh_AskPass_Require: "force",
  ssh_askpass_prompt: "confirm",
  Whaleshark_Askpass_Token: "old",
  whaleshark_askpass_socket: "old",
  Display: "old",
  Wayland_Display: "old",
};
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function checkChild(call: Spawned, person = false) {
  expect(call.options).toMatchObject({
    detached: false,
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: false,
  });
  expect(call.command).toMatch(/^[a-z]:\\/i);
  const childEnv = call.options.env!;
  expect(childEnv.SSH_AUTH_SOCK).toBe("keep");
  expect(childEnv.SSH_ASKPASS_REQUIRE).toBe(person ? "force" : "never");
  expect(Object.values(childEnv)).not.toContain("old");
  if (!person)
    expect(Object.keys(childEnv).filter((k) => /ASKPASS/i.test(k))).toEqual([
      "SSH_ASKPASS_REQUIRE",
    ]);
}
function fixture(values: NodeJS.ProcessEnv = env, file = (path: string) => !!path) {
  const { spawn, spawned } = fakeSpawn();
  const exists = vi.fn(file);
  const platform = platformFor("win32", { cwd: "c:\\here", file: exists });
  const gate = new OpenSshGate(values, spawn, platform);
  async function version(line: string, code = 0) {
    await advance();
    const call = spawned.at(-1)!;
    expect(call.args).toEqual(["-V"]);
    call.child.err(line);
    call.child.end(code);
    await advance();
  }
  return { gate, spawned, version, exists };
}
test("safe discovery skips aliases, old clients and other ports, and refreshes on retry", async () => {
  const { gate, version, exists, spawned } = fixture();
  await version("OpenSSH_for_Windows_8.1p1");
  await version("OpenSSH_9.0p1");
  await version("OpenSSH_for_Windows_8.4");
  expect(await gate.current()).toEqual({ ok: true, program: "E:\\bin\\ssh.exe" });
  expect(exists.mock.calls.flat()).toEqual([system, fallback, "E:\\bin\\ssh.exe"]);
  expect(spawned.map((c) => c.command)).toEqual([system, fallback, "E:\\bin\\ssh.exe"]);
  spawned.forEach((c) => checkChild(c));
  const one = gate.refresh();
  expect(gate.refresh()).toBe(one);
  await version("OpenSSH_for_Windows_9.5p1, LibreSSL 3.8.2\r\n");
  expect(await one).toEqual({ ok: true, program: system });
  expect(spawned).toHaveLength(4);
});
test("the search checks 64 distinct files and no relative or current roots", async () => {
  const paths = Array.from({ length: 65 }, (_, i) => "C:/bin" + i);
  const { gate, exists, spawned } = fixture(
    { SystemRoot: "C:/here", ProgramFiles: "C:/x/../HERE", PATH: paths.join(";") },
    () => false,
  );
  expect(await gate.current()).toMatchObject({
    ok: false,
    message: expect.stringContaining("Try again"),
  });
  expect(exists).toHaveBeenCalledTimes(64);
  expect(exists).toHaveBeenLastCalledWith("C:\\bin63\\ssh.exe");
  expect(spawned).toHaveLength(0);
});
test("the environment bound counts UTF-16 units", async () => {
  const path = "C:/a;" + "😀".repeat(16381);
  expect(path).toHaveLength(32767);
  const exact = fixture({ PATH: path }, () => false);
  await exact.gate.current();
  expect(exact.exists).toHaveBeenCalledOnce();
  const tooLong = fixture({ PATH: path + "x" }, () => false);
  expect(await tooLong.gate.current()).toEqual({
    ok: false,
    message:
      "Whaleshark needs Windows' OpenSSH client. Open Start, search for Optional Features, and add OpenSSH Client. Then press Try again.",
  });
  expect(tooLong.exists).not.toHaveBeenCalled();
});
test.each(["OpenSSH_for_Windows_8.1", "OpenSSH_9.5", "bad\x07" + "é".repeat(140) + "\nsecond", ""])(
  "unusable version %s gives bounded guidance",
  async (line) => {
    const { gate, version } = fixture({ SystemRoot: "C:/Windows" });
    await version(line);
    const cleaned = Array.from(line.replace("\x07", "?")).slice(0, 120).join("");
    expect(await gate.current()).toEqual({
      ok: false,
      message:
        "Whaleshark needs OpenSSH 8.4 or newer. This computer has " +
        (cleaned || "no version to report") +
        ". Install a newer OpenSSH for Windows, then press Try again.",
    });
  },
);
test("the first hung child cannot consume another five seconds per candidate", async () => {
  const { gate, spawned, version } = fixture();
  await advance(2500);
  await version("old");
  await advance(2499);
  expect(spawned[1]!.child.signals).toEqual([]);
  await advance(1);
  expect(await gate.current()).toMatchObject({
    ok: false,
    message: expect.stringContaining("Try again"),
  });
  expect(spawned[1]!.child.signals).toEqual(["SIGKILL"]);
  expect(spawned).toHaveLength(2);
});
test("an exact 1 KiB native version succeeds only on a clean exit", async () => {
  const { gate, version, spawned } = fixture();
  const line = "OpenSSH_for_Windows_9.5p2, ".padEnd(1024, "x");
  await version(line, 1);
  await version(line + "x");
  await version(line);
  expect(spawned.map(({ child }) => child.signals)).toEqual([[], ["SIGKILL"], []]);
  expect(await gate.current()).toEqual({ ok: true, program: "E:\\bin\\ssh.exe" });
});

test("a version process that fails to start cannot affect the next candidate", async () => {
  const { gate, version, spawned } = fixture();
  await advance();
  const child = spawned[0]!.child;
  child.emit("error", Object.assign(new Error(), { code: "ENOENT" }));
  child.err("OpenSSH_for_Windows_9.5p2");
  child.end(0);
  await version("OpenSSH_for_Windows_8.4");
  expect(await gate.current()).toEqual({ ok: true, program: fallback });
  expect(child.signals).toEqual(["SIGKILL"]);
});

test("version output is limited to 1024 bytes across both streams", async () => {
  const { gate, spawned } = fixture({ SystemRoot: "C:/Windows" });
  await advance();
  const { child } = spawned[0]!;
  child.out("x".repeat(512));
  child.err("x".repeat(511));
  expect(child.signals).toEqual([]);
  child.err("xOpenSSH_for_Windows_9.5p1");
  expect(child.signals).toEqual(["SIGKILL"]);
  expect(await gate.current()).toMatchObject({ ok: false });
});
test("both config queries and the link reuse the gate, and Tailscale only comes from safe PATH entries", async () => {
  const { spawn, spawned } = fakeSpawn();
  const platform = platformFor("win32", {
    cwd: "c:/here",
    file: (path) => path === fallback || path === "E:\\bin\\tailscale.exe",
  });
  const links = sshLinks({
    app: { name: "app", version: "1.0.0" },
    env,
    platform,
    spawn,
    log: vi.fn(),
    home: "C:/User",
  });
  const connection = links.connect({ id: entry.id, socket: "test", entry: () => entry });
  connection.start();
  const view = links.describe(entry);
  await advance();
  expect(spawned).toHaveLength(1);
  spawned[0]!.child.err("OpenSSH_for_Windows_9.5p1");
  spawned[0]!.child.end(0);
  await advance();
  const describe = spawned.find((c) => c.args.includes("-G"))!;
  expect(describe.args).toEqual(["-G", "--", entry.host]);
  describe.child.out("user me\r\nhostname box.ts.net\r\nport 2222\r\n");
  describe.child.end(0);
  expect(await view).toEqual({ hostname: "box.ts.net", user: "me", port: 2222 });
  const link = spawned.find((c) => c.args.includes(remoteCommand))!;
  expect(link.args.slice(-3)).toEqual(["--", entry.host, remoteCommand]);
  expect(link.args).toContain("ControlMaster=no");
  expect(link.args).toContain("ControlPath=none");
  expect(link.args).not.toContain("ProxyCommand=false");
  link.child.err("Connection timed out\n");
  link.child.end(255);
  await advance();
  expect(spawned[3]!.args).toEqual(describe.args);
  spawned[3]!.child.out("hostname box.ts.net\n");
  spawned[3]!.child.end(0);
  await advance();
  expect(spawned[4]!.args).toEqual(["status", "--json"]);
  spawned[4]!.child.out('{"BackendState":"Stopped"}');
  spawned[4]!.child.end(0);
  await advance();
  expect(connection.state).toMatchObject({
    state: "unavailable",
    message: expect.stringContaining("Tailscale is off"),
  });
  expect(spawned.map((c) => c.command)).toEqual([
    fallback,
    fallback,
    fallback,
    fallback,
    "E:\\bin\\tailscale.exe",
  ]);
  spawned.forEach((c) => checkChild(c));
  connection.close();
});
const platform = platformFor("win32");
test("person environment replaces inherited prompts regardless of case", () => {
  const binding = { program: "C:\\prompt.exe", socket: "pipe", token: "test" };
  expect(sshEnvironment(env, binding, platform)).toEqual({
    systemRoot: env.systemRoot,
    PROGRAMFILES: env.PROGRAMFILES,
    Path: env.Path,
    SSH_AUTH_SOCK: "keep",
    SSH_ASKPASS: binding.program,
    SSH_ASKPASS_REQUIRE: "force",
    WHALESHARK_ASKPASS_SOCKET: "pipe",
    WHALESHARK_ASKPASS_TOKEN: "test",
  });
});
test("Windows identities round-trip, and only a leading tilde expands", async ({
  onTestFinished,
}) => {
  const { path, remove } = await temporaryFolder();
  onTestFinished(remove);
  const store = new MachineStore(path, Date.now, platform);
  const home = "D:\\Users\\Test User";
  for (const identityFile of [
    "C:/my key",
    "c:\\my key",
    "~/some key",
    "~\\some key",
    "D:/" + "é".repeat(510) + "x",
  ]) {
    const machine = { ...entry, identityFile };
    store.write({ machines: [machine] });
    expect(store.read()).toEqual({ problem: false, data: { machines: [machine] } });
    const identity = identityFile.startsWith("~") ? home + "\\some key" : identityFile;
    const result = sshArguments(machine, undefined, { platform, home });
    if (!result.ok) throw new Error(result.message);
    expect(result.args.slice(-5)).toEqual(["-i", identity, "--", entry.host, remoteCommand]);
  }
  for (const identityFile of [
    "C:relative",
    "\\key",
    "/key",
    "//host/file",
    "\\\\server\\file",
    "\\\\?\\C:\\key",
    "\\\\.\\device",
    "C:/x\t",
    "C:/" + "é".repeat(511),
  ]) {
    const bad = { ...entry, identityFile };
    expect(checkEntry(bad, [], undefined, platform)).toMatchObject({ field: "identityFile" });
    expect(sshArguments(bad, undefined, { platform }).ok).toBe(false);
    writeFileSync(store.path, JSON.stringify({ machines: [bad] }));
    expect(store.read().problem).toBe(true);
  }
  writeFileSync(store.path, " ".repeat(maxStoreBytes + 1));
  expect(store.read().problem).toBe(true);
});
test("a stalled file probe times out before a child starts", async () => {
  const { spawn, spawned } = fakeSpawn();
  const platform = platformFor("win32", { file: () => new Promise<boolean>(() => {}) });
  const gate = new OpenSshGate(env, spawn, platform);
  await advance(5000);
  expect(await gate.current()).toMatchObject({
    ok: false,
    message: expect.stringContaining("Try again"),
  });
  expect(spawned).toHaveLength(0);
});
test.each(["version", "description"] as const)(
  "quit ends an outstanding %s query by handle",
  async (stage) => {
    const { spawn, spawned } = fakeSpawn();
    const platform = platformFor("win32", { file: () => true });
    const links = sshLinks({
      app: { name: "app", version: "1.0.0" },
      env,
      platform,
      spawn,
      log: vi.fn(),
    });
    const pending = links.describe(entry);
    await advance();
    if (stage === "description") {
      spawned[0]!.child.err("OpenSSH_for_Windows_9.5p1");
      spawned[0]!.child.end(0);
      await advance();
    }
    links.close();
    expect(await pending).toHaveProperty("error");
    expect(spawned).toHaveLength(stage === "version" ? 1 : 2);
    expect(spawned.at(-1)!.child.signals).toEqual(["SIGKILL"]);
  },
);
test.each(["missing", "timeout", "overflow"])(
  "optional Tailscale status is bounded when %s",
  async (mode) => {
    const { spawn, spawned } = fakeSpawn();
    const platform = platformFor("win32", { file: () => mode !== "missing" });
    const hint = tailnetHint({ host: "box.ts.net" }, { env, platform, spawn });
    await advance();
    if (mode === "missing") expect(spawned).toHaveLength(0);
    else {
      const child = spawned[0]!.child;
      if (mode === "timeout") {
        await advance(4999);
        expect(child.signals).toEqual([]);
        await advance(1);
      } else {
        child.out("x".repeat(1024 * 1024 - 1));
        expect(child.signals).toEqual([]);
        child.out("x");
      }
      expect(child.signals).toEqual(["SIGKILL"]);
    }
    expect(await hint).toContain("is a Tailscale address");
  },
);
