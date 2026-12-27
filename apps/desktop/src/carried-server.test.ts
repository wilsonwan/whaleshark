import { realpathSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { carriedServer, installer } from "./carried-server";

let home: string, folder: string, manifest: string;
const entry = "main.ts";
const version = "0.0.1+abc";
const read = (log = vi.fn()) => carriedServer(true, { kind: "default" }, home, log);
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  folder = join(home, "server");
  mkdirSync(folder);
  manifest = join(folder, "bundle.json");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});
test("only packaged default instances read the manifest, up to all three limits", () => {
  const log = vi.fn();
  expect(carriedServer(false, { kind: "default" }, home, log)).toBeUndefined();
  expect(carriedServer(true, { kind: "other", id: "1", label: "x" }, home, log)).toBeUndefined();
  expect(log).not.toHaveBeenCalled();
  expect(read(log)).toBeUndefined();
  expect(log).toHaveBeenCalledOnce();
  const max = { version: "0.0.1+" + "a".repeat(58), entry: "a".repeat(512) };
  const text = JSON.stringify(max).padEnd(4 * 1024 * 1024);
  writeFileSync(manifest, text);
  expect(read()).toEqual({ ...max, folder });
  writeFileSync(manifest, text + " ");
  expect(read()).toBeUndefined();
});
test.each([
  "null",
  "{",
  ...["", "../x", "./x", "a//b", "/x", "a/", "a/../b", "a\0b", 4, "é".repeat(257)].map((entry) =>
    JSON.stringify({ entry, version }),
  ),
  ...[false, "0.1", "0.0.1+" + "a".repeat(59)].map((version) => JSON.stringify({ entry, version })),
])("rejects invalid manifest %s", (text) => {
  writeFileSync(manifest, text);
  expect(read()).toBeUndefined();
});
function setup(body: string) {
  symlinkSync(process.execPath, join(folder, "node"));
  writeFileSync(join(folder, entry), body);
  const success = vi.fn(() => "Menu unchanged");
  const env = {
    HOME: home,
    XDG_DATA_HOME: home,
    XDG_CONFIG_HOME: home,
    NODE_OPTIONS: "--invalid",
    ELECTRON_RUN_AS_NODE: "1",
  };
  return { install: installer({ folder, version, entry }, home, env, success), success };
}
test("concurrent installs share a clean child and one successful setup", async () => {
  const { install, success } = setup(`
    if (process.env.NODE_OPTIONS || process.env.ELECTRON_RUN_AS_NODE ||
        process.cwd() !== process.env.HOME || process.argv.slice(2).join() !== "install" ||
        process.execArgv.join() !== "--disable-sigusr1") process.exit(2);
 `);
  const first = install();
  expect(install()).toBe(first);
  expect(await first).toEqual({ ok: true, message: "Menu unchanged" });
  expect(success).toHaveBeenCalledOnce();
  await install();
  expect(success).toHaveBeenCalledTimes(2);
});
test("a successful install reports failed lingering alongside the menu notice", async () => {
  const { install } = setup(`
    console.log("Starts with this computer: no");
    console.error("Warning: the server could not be set to keep running (Access denied). " +
      "The server will start only at your first login and stop at your last logout. " +
      "A person with administrator rights can fix this with: sudo loginctl enable-linger tester");
    console.log("Removed old folders: 1");
  `);
  expect(await install()).toEqual({
    ok: true,
    message:
      "The server starts at your first login and stops at your last logout. " +
      "Ask an administrator to run sudo loginctl enable-linger tester\nMenu unchanged",
  });
});
test.each([
  [8, "This computer already runs a newer server."],
  [4, "Server installation failed (exit code 4).\n" + "a\n".repeat(19) + "end?"],
] as const)("failure %i reports only the last lines", async (code, message) => {
  const { install, success } = setup(
    `process.stderr.write("lost".repeat(20000)+"\\n"+"a\\n".repeat(30)+"end\\x01\\n"); process.exitCode=${code}`,
  );
  expect(await install()).toEqual({ ok: false, message });
  expect(success).not.toHaveBeenCalled();
});
test("a long last line fits together with the exit code", async () => {
  const { install } = setup('process.stdout.write("a".repeat(90000)+"end");process.exitCode=1');
  const result = await install();
  expect(result.message).toHaveLength(4000);
  expect(result.message).toMatch(/exit code 1.*\na+end$/);
});
test("a hung installer is stopped at three minutes", async () => {
  vi.useFakeTimers();
  const { install } = setup("setInterval(()=>{},1000)");
  const result = install();
  vi.advanceTimersByTime(180000);
  expect(await result).toMatchObject({ ok: false, message: expect.stringContaining("timed out") });
});

test("an absent executable fails without writing an entry", async () => {
  const success = vi.fn();
  const install = installer(
    { folder, entry, version },
    home,
    { HOME: home, XDG_DATA_HOME: home, XDG_CONFIG_HOME: home },
    success,
  );
  expect(await install()).toMatchObject({
    ok: false,
    message: expect.stringContaining("Could not start"),
  });
  expect(success).not.toHaveBeenCalled();
});

test("the 64 KiB tail applies across both streams before trimming lines", async () => {
  const { install } = setup(`
   process.stdout.write("gone",()=>process.stderr.write("kept"+" ".repeat(65532),()=>process.exit(4)));
 `);
  expect((await install()).message).toBe("Server installation failed (exit code 4).\nkept");
});
