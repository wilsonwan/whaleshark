import { afterEach, expect, test, vi } from "vite-plus/test";
import { serverReleaseFileName, type ServerRelease } from "@whaleshark/server-release";
import { entry, fakeSpawn, temporaryFolder } from "../ssh/test-support";
import { sshCarrier, sshTransport, type SshCarrierDeps } from "../ssh/carrier";
import { checkChange, ownReport, parseProbe, remoteReport, report, type Facts } from "./probe";
import { Output, runRemote, type Run } from "./run";
import { rollbackResult } from "./rollback";
import { Directory } from "./directory";
import type { RequestOutcome } from "../server-connection";

const id = "012345abcdef";
const version = "2.0.0+test";
const record = { size: 123, sha256: "a".repeat(64) };
const release: ServerRelease = {
  version,
  files: {
    "linux-x64": { ...record, name: serverReleaseFileName(version, "x64") },
    "linux-arm64": { ...record, name: serverReleaseFileName(version, "arm64"), size: 321 },
  },
};
const probe = `os=Linux
arch=x86_64
libc=glibc 2.28
systemd=yes
linger=yes
fetch=curl
packages=apt
tools=sha256sum tar gzip
free=716800
current=1.2.3
service=yes
update=none
result=none
`;
const run = (action: Run["action"]) => ({
  action,
  signal: new AbortController().signal,
  progress: vi.fn(),
});
function result(action: Run["action"], text: string, code = 0, error = "") {
  const output = new Output(run(action));
  output.push(Buffer.from(text));
  output.push(Buffer.from(error), true);
  return { output, code };
}
const read = (text = probe) => parseProbe(result("probe", text));

test.each([
  "os",
  "arch",
  "libc",
  "systemd",
  "linger",
  "fetch",
  "packages",
  "tools",
  "free",
  "current",
])("absence of %s is never not-installed", (field) => {
  expect(() => read(probe.replace(new RegExp("^" + field + "=.*\\n", "m"), ""))).toThrow();
});
test.each([
  "sparc",
  "other=stuff",
  "=extra",
  "",
  "current=bad",
  "current= none",
  "service=1",
  "tools=other",
  "current=../server",
  "free=-1",
  "free=1.2",
  "systemd=false",
  "linger=true",
  "fetch=bad",
  "packages=bad",
  "packages=toString",
])("malformed %s", (field) => {
  const key = field.split("=")[0]!;
  const record = new RegExp("^" + key + "=.*", "m");
  const text =
    key && record.test(probe)
      ? probe.replace(record, field)
      : probe.replace("x86_64", "x86_64\n" + field);
  expect(() => read(text)).toThrow("Could not read");
});
test("tells an update that the computer took over and how the last one ended", () => {
  expect(read()).toMatchObject({ update: null, result: null });
  const text = probe
    .replace("update=none", "update=0123456789ab itself wait 2.0.0")
    .replace("result=none", "result=failed 1.9.0 It did not start.");
  expect(read(text)).toMatchObject({
    update: { id: "0123456789ab", by: "itself", state: "wait", version: "2.0.0" },
    result: { outcome: "failed", version: "1.9.0", problem: "It did not start." },
  });
});
test.each([
  "update=0123456789ab person later 2.0.0",
  "update=0123456789ab person wa",
  "update=",
  "result=later 2.0.0",
  "result=failed 2.",
  "result=failed 2.0.0 \u0000" + "a".repeat(500),
])("an update that a later version tells in its own way counts as none: %s", (field) => {
  const known = field.startsWith("update") ? /^update=.*/m : /^result=.*/m;
  const facts = read(probe.replace(known, field));
  expect(facts.current).toBe("1.2.3");
  expect(facts.update).toBeNull();
  if (!field.startsWith("result=failed 2.0.0 ")) expect(facts.result).toBeNull();
});
test("the limits are in bytes; an incomplete current is not an answer", () => {
  const padded = probe + "\n".repeat(65536 - Buffer.byteLength(probe));
  expect(result("probe", padded).output.truncated).toBe(false);
  expect(result("probe", padded + "\n").output.truncated).toBe(true);
  expect(() => read(padded + "\n")).toThrow();
  expect(() => read(probe.trim())).toThrow();
  const full = probe.replace("Linux", "é".repeat(128));
  expect(read(full).os).toHaveLength(128);
  expect(() => read(full.replace("é", "éa"))).toThrow();
  const longest = "1.0.0+" + "a".repeat(58);
  const facts = read(probe + `versions=${longest}\n` + "versions=1.0.0\n".repeat(7));
  expect(() => read(probe + `versions=${longest}x\n`)).toThrow();
  expect(() => read(probe + "versions=1.0.0\n".repeat(9))).toThrow();
  expect(facts.versions).toHaveLength(8);
  expect(facts.versions[0]).toBe(longest);
});
test.each<[Partial<Facts>, string]>([
  [{ os: "Darwin" }, "Linux"],
  [{ arch: "ppc" }, "x64 and arm64"],
  [{ libc: "musl" }, "glibc"],
  [{ libc: "glibc 2.27" }, "2.28"],
  [{ libc: "unknown" }, "glibc"],
  [{ systemd: false }, "user service manager"],
])("unsupported %j", (fields, reason) => {
  const info = remoteReport("test", { ...read(), ...fields }, release);
  expect(info.unsupported).toContain(reason);
  expect(() => checkChange(info, { state: "connecting", socket: "", machine: id }, true)).toThrow(
    reason,
  );
});
test("a stopped Linux service can be repaired locally or with confirmation over SSH", () => {
  const info = remoteReport("box", { ...read(), current: version }, release);
  const state = { state: "not-running", socket: "", machine: id, connectedBefore: false } as const;
  expect(() => checkChange(info, state, false)).toThrow();
  expect(() => checkChange(info, state, false, true)).not.toThrow();
  const older = remoteReport("box", read(), release);
  expect(() => checkChange(older, state, false)).toThrow();
  expect(() => checkChange(older, state, false, true)).not.toThrow();
  const local = { ...state, machine: "local" };
  expect(() => checkChange(info, local, false)).not.toThrow();
  expect(() => checkChange(older, local, false)).not.toThrow();
  expect(() =>
    checkChange(info, { ...local, state: "not-installed", reason: "missing" }, false),
  ).not.toThrow();
});

test.each(["arm64", "aarch64", "x86_64"])("select the release for %s", (arch) => {
  const info = remoteReport("box", { ...read(), arch, fetch: "none", tools: [] }, release);
  expect(info.unsupported).toBeUndefined();
  expect(info.size).toBe(arch === "x86_64" ? 123 : 321);
  expect(info.missing).toBe(
    "box needs curl or wget, sha256sum, tar, gzip. Run this in a terminal on it, then check again: sudo apt install curl ca-certificates coreutils tar gzip",
  );
});
test.each<[Facts["packages"], string]>([
  ["apt", "sudo apt install curl ca-certificates"],
  ["dnf", "sudo dnf install curl ca-certificates"],
  ["zypper", "sudo zypper install curl ca-certificates"],
  ["pacman", "sudo pacman -S curl ca-certificates"],
])("a computer with %s and no download program gets one command to run", (packages, command) => {
  const info = remoteReport("box", { ...read(), fetch: "none", packages }, release);
  expect(info.missing).toBe(
    `box needs curl or wget. Run this in a terminal on it, then check again: ${command}`,
  );
});
test("without a known package manager only what is missing is named", () => {
  const facts: Facts = { ...read(), fetch: "none", packages: "none" };
  expect(remoteReport("box", facts, release).missing).toBe(
    "box needs curl or wget. Install that on it, then check again.",
  );
  expect(remoteReport("box", read(), release).missing).toBeUndefined();
});
test("only strictly older versions can be offered for rollback or update", () => {
  const info = report(
    { current: "1.5.0", versions: ["1.5.0+build", "1.4.0", "2.0.0", "1.5.0-rc.1"] },
    version,
  );
  expect(info.previous).toBe("1.5.0-rc.1");
  const state = {
    machine: id,
    socket: "",
    state: "unavailable" as const,
    connectedBefore: false,
    message: "offline",
  };
  expect(() => checkChange(info, state, true)).not.toThrow();
  expect(() => checkChange(info, state, false)).toThrow();
  for (const current of ["2.0.0", "2.0.0+another", "2.0.1"])
    expect(() => checkChange({ ...info, current }, state, true)).toThrow();
  expect(() => checkChange({ ...info, version: undefined }, state, true)).toThrow(
    "carries no server release",
  );
});

test("stage and progress require complete lines up through 4104 bytes", () => {
  const line = "STAGED /" + "a".repeat(4095);
  const action = run("stage");
  const out = new Output(action);
  for (const piece of ["STEP down", "load\nSTEP forged\n", line, "\n"])
    out.push(Buffer.from(piece));
  expect(out.completeStage).toBe(true);
  expect(action.progress.mock.calls).toEqual([["download"]]);
  for (const text of [
    line,
    line + "x\n",
    "STAGED \n",
    "STAGED /a\nother\n",
    "STAGED /stage\npartial",
    "STAGED relative\n",
    "STAGED /bad\0\n",
  ])
    expect(result("stage", text).output.completeStage).toBe(false);
  expect(result("stage", "STAGED /$(never) ' <tag>\n").output.completeStage).toBe(true);
});
test("tails, line limits and diagnostic controls", () => {
  const out = result(
    "install",
    "x".repeat(80000) + "last\n",
    4,
    "y".repeat(20000) + "\x1b<tag>",
  ).output;
  const controls = result("install", "", 1, "a\u202eb\u200bc").output;
  expect(controls.failure(1, "failed").message).toContain("a[U+202E]b[U+200B]c");
  expect(out.stdout.length).toBe(65536);
  expect(out.text.endsWith("last\n")).toBe(true);
  expect(out.stderr.length).toBe(16384);
  expect(out.failure(4, "bad").message).toHaveLength(4000);
  expect(out.failure(4, "bad").message.endsWith("?<tag>")).toBe(true);
  expect(
    result("install", "hidden\n" + "line\n".repeat(20)).output.failure(1, "bad").message,
  ).not.toContain("hidden");
  expect(result("enableLinger", "x".repeat(4097)).output.stdout.length).toBe(4096);
});
const versions = { from: "2.0.0", to: "1.0.0" };
const date = "20260103T000000Z";
const preview = JSON.stringify({ ...versions, restoresBackupFrom: date });
const rolled = JSON.stringify({
  ...versions,
  restoredBackup: date,
  keptDatabase: "server.db.rolled-back-" + date,
});
test("one rollback record fits 4096 bytes and its nullable fields are checked", () => {
  const parse = (text: string) => rollbackResult(result("rollbackPreview", text), true);
  expect(parse(preview.padEnd(4096)).preview?.restoresBackupFrom).toBe(date);
  for (const bad of [
    preview.padEnd(4097),
    preview + preview,
    "{}",
    preview.replace(date, "20260230T000000Z"),
    preview.replace("2.0.0", "0.0.1"),
    "null",
  ])
    expect(() => parse(bad)).toThrow();
  for (const bad of [
    rolled.padEnd(4097),
    rolled.replace("server.db", "../server.db"),
    rolled.replace(date, "bad"),
  ])
    expect(() => rollbackResult(result("rollback", bad), false)).toThrow();
  const plain = JSON.stringify({ ...versions, restoredBackup: null, keptDatabase: null });
  for (const done of [rolled, plain])
    expect(rollbackResult(result("rollback", done), false)).toEqual({});
  const failed = (text: string) => () => rollbackResult(result("rollback", text, 1), false);
  expect(failed(rolled)).toThrow("server.db.rolled-back-" + date);
  expect(failed(plain)).toThrow("No backup was restored");
});
test.each([
  [1, "service"],
  [2, "installed"],
  [3, "locked"],
  [4, "usable"],
  [10, "No matching backup"],
] as const)("rollback exit %i", (code, reason) => {
  const parse = () =>
    rollbackResult(result("rollback", rolled, code, "hidden\nfirst" + "z".repeat(512)), false);
  expect(parse).toThrow(reason);
  expect(parse).toThrow("Rolled back");
  expect(parse).not.toThrow("first");
  expect(() => rollbackResult(result("rollbackPreview", preview, code), true)).toThrow(reason);
});

afterEach(() => vi.useRealTimers());
async function command(action: Run["action"], client = true) {
  vi.useFakeTimers();
  const { spawn, spawned } = fakeSpawn();
  const ssh: SshCarrierDeps = {
    spawn,
    env: { PATH: "/fixture" },
    entry: () => entry,
    control: () => ({ ok: true, path: "/fixture/box.ctl" }),
    openssh: async () => ({ ok: true }),
    hint: async () => undefined,
    log: vi.fn(),
  };
  const deps = { ...ssh, transport: sshTransport(ssh) };
  const options = { ...run(action), kind: "person" as const, script: "echo test" };
  const pending = runRemote(deps, client, options);
  const answer = pending.catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(0);
  return { pending, answer, child: spawned[0]?.child, deps, spawned, options };
}
test.each([
  ["probe", 20000],
  ["enableLinger", 20000],
  ["stage", 900000],
  ["install", 180000],
  ["rollbackPreview", 30000],
  ["rollback", 120000],
] as const)("%s closes its child at %i milliseconds", async (action, ms) => {
  const { answer, child } = await command(action);
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(child?.signals).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(child?.signals).toEqual(["SIGKILL"]);
  const { message } = (await answer) as Error;
  const check = action === "probe" || action === "rollbackPreview";
  if (action === "stage")
    return expect(message).toBe(
      "The setup was cut off. Nothing was installed. The command timed out.",
    );
  expect(message).toContain(check ? "The check was cut off" : "may or may not be done");
  if (action === "probe") return expect(message).toMatch(/The command timed out\.$/);
  expect(message).toMatch(/Press Check again\.$/);
});
test("bounded noise and a remote usage exit stay separate from attach and its login errors", async () => {
  const { pending, child } = await command("probe");
  child!.out("x".repeat(65536) + "WHALE", "SHARK-SETUP\n" + probe);
  child!.err("Permission denied\nWHALESHARK-SETUP\nreal diagnostic");
  child!.end(2);
  const { output, code } = await pending;
  expect(code).toBe(2);
  expect(output.text).toBe(probe);
  expect(output.error).toBe("real diagnostic");
  const second = await command("probe");
  second.child!.out("x".repeat(65537) + "WHALESHARK-SETUP\n");
  expect(await second.answer).toMatchObject({ message: expect.stringContaining("64 KiB") });
});
test("a person action without prompts never starts; live-only work refuses a direct fallback", async () => {
  const { answer, deps, options, spawned } = await command("probe", false);
  expect(await answer).toMatchObject({ message: expect.stringContaining("prompts") });
  await expect(runRemote(deps, false, { ...options, liveOnly: true })).rejects.toThrow(
    "no longer connected",
  );
  expect(spawned).toHaveLength(0);
});
test("the link waits for an older direct setup master and its socket cleanup", async ({
  onTestFinished,
}) => {
  const { path, remove } = await temporaryFolder();
  onTestFinished(remove);
  const { deps, options, spawned } = await command("probe", false);
  const open = sshCarrier({ ...deps, control: () => ({ ok: true, path: path + "/control" }) });
  const direct = open.setup((d, client) =>
    runRemote(d, client, { ...options, kind: "background" }),
  );
  const link = open({ connected: vi.fn(), data: vi.fn(), closed: vi.fn(), failed: vi.fn() });
  await vi.advanceTimersByTimeAsync(0);
  expect(spawned).toHaveLength(1);
  spawned[0]!.child.out("WHALESHARK-SETUP\n" + probe);
  spawned[0]!.child.end(0);
  await direct;
  await vi.advanceTimersByTimeAsync(0);
  expect(spawned).toHaveLength(2);
  link.close();
});
test("held directory bytes include the full change, with a new read on overflow", async () => {
  vi.useFakeTimers();
  const change = { epoch: "e", previous: 1, seq: 2, entities: [] };
  const bytes = Buffer.byteLength(JSON.stringify(change));
  for (const limit of [bytes, bytes - 1]) {
    const read = vi.fn(async (): Promise<RequestOutcome> => ({
      outcome: "result",
      machine: "local",
      connection: 1,
      result: { epoch: "e", reset: true, seq: 1, entities: [] },
    }));
    const directory = new Directory(read, { events: 1000, bytes: limit });
    directory.reset(1);
    directory.watch();
    directory.change(change);
    await vi.advanceTimersByTimeAsync(0);
    expect(directory.activity).toBe(limit === bytes ? "idle" : "unknown");
    await vi.advanceTimersByTimeAsync(5000);
    expect(read).toHaveBeenCalledTimes(limit === bytes ? 1 : 2);
  }
});
test("a changed host key keeps its explanation", async () => {
  const { child, answer } = await command("probe");
  child!.err("REMOTE HOST IDENTIFICATION HAS CHANGED\n");
  child!.end(255);
  expect(await answer).toMatchObject({
    message: expect.stringContaining("host key of build.example.test has changed"),
  });
});

test("where the app is the administrator, it adds the tools that a package manager has", () => {
  const facts = { ...read(), fetch: "none" as const, tools: ["tar", "gzip"] };
  const own = ownReport("this computer", facts, release);
  expect(own.adds).toEqual(["curl", "ca-certificates", "coreutils"]);
  expect(own.missing).toBeUndefined();
  expect(ownReport("this computer", { ...facts, packages: "none" }, release)).toEqual(
    remoteReport("this computer", { ...facts, packages: "none" }, release),
  );
  expect(ownReport("this computer", read(), release).adds).toBeUndefined();
});

test("a remote check interrupted after login does not ask for another sign-in", async () => {
  const { answer, child } = await command("probe");
  child!.err("Permission denied (password).");
  child!.out("WHALESHARK-SETUP\n");
  child!.end(255);
  expect(((await answer) as Error).message).toBe("The check was cut off before it finished.");
});
test("a refused check does not assume a Check again button", async () => {
  const { answer, child } = await command("probe");
  child!.err("Permission denied (password).");
  child!.end(255);
  expect(((await answer) as Error).message).toBe(
    "The check was cut off before it finished. SSH needs you to sign in or check the host key.",
  );
});

test("a Tailscale sign-in during a check does not assume a Connect button", async () => {
  const { answer, child } = await command("probe");
  child!.err("https://login.tailscale.com/example\n");
  await vi.advanceTimersByTimeAsync(0);
  expect(((await answer) as Error).message).toBe("Tailscale asks you to sign in.");
});
