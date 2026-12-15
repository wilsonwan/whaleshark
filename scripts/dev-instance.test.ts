import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  isolatedEnvironment,
  killStartedServers,
  removeIsolatedEnvironment,
  startProcess,
  withTimeout,
} from "../apps/server/src/test-support.ts";
import { maxSocketPathBytes } from "../apps/server/src/paths.ts";
import { devDataDir, devDesktopArgs, SocketPathTooLong } from "./dev-instance.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-dev-"));
});
afterEach(() => {
  killStartedServers();
  rmSync(root, { recursive: true, force: true });
});
afterAll(removeIsolatedEnvironment);

const devServer = fileURLToPath(new URL("dev-server.ts", import.meta.url));
const devDesktop = fileURLToPath(new URL("dev-desktop.ts", import.meta.url));

function homeOfLength(length: number): string {
  return `/${"h".repeat(length - 1)}`;
}

function checkoutNamed(name: string): string {
  const checkout = join(root, name);
  mkdirSync(checkout);
  return checkout;
}

test("a checkout keeps its data folder across runs, outside the checkout", () => {
  const checkout = join(root, "whaleshark");
  mkdirSync(checkout);
  const dataDir = devDataDir(checkout, "/home/user");
  expect(devDataDir(checkout, "/home/user")).toBe(dataDir);
  expect(dataDir).toMatch(/^\/home\/user\/\.whaleshark-dev\/whaleshark-[0-9a-f]{12}$/);
});

test("the development desktop passes extra arguments on, but keeps its own port and data folder", () => {
  expect(
    devDesktopArgs("5173", "/data", [
      "--remote-debugging-port=9333",
      "--data-dir=/elsewhere",
      "--web-dev-port",
    ]),
  ).toEqual(["--web-dev-port=5173", "--data-dir=/data", "--remote-debugging-port=9333"]);
});

test("two checkouts get different data folders, and a link to a checkout gets the same", () => {
  const one = join(root, "one", "whaleshark");
  const two = join(root, "two", "whaleshark");
  mkdirSync(one, { recursive: true });
  mkdirSync(two, { recursive: true });
  symlinkSync(one, join(root, "link"));
  expect(devDataDir(one, "/h")).not.toBe(devDataDir(two, "/h"));
  expect(devDataDir(join(root, "link"), "/h")).toBe(devDataDir(one, "/h"));
});

test.each(["SIGTERM", "SIGINT"] as const)(
  "%s to the runner stops the server, and the runner exits with the server's code",
  async (signal) => {
    const checkout = fileURLToPath(new URL("..", import.meta.url));
    const dataDir = devDataDir(checkout, isolatedEnvironment().HOME ?? "");
    const runner = startProcess([devServer]);
    await runner.waitForLog(/^Listening on /m);
    expect(runner.stdout()).toContain(`Data folder: ${dataDir}`);
    expect(runner.stderr()).toContain(`Listening on ${join(dataDir, "server.sock")}`);

    const second = startProcess([devServer]);
    expect((await withTimeout(second.exited, 10_000, "the second runner to exit")).code).toBe(3);

    runner.child.kill(signal);
    expect((await withTimeout(runner.exited, 5000, "the runner to exit")).code).toBe(0);
    expect(runner.stderr()).toContain(`Stopping after ${signal}`);
    expect(existsSync(join(dataDir, "server.sock"))).toBe(false);
  },
  20_000,
);

const socketBytes = (dataDir: string) => Buffer.byteLength(join(dataDir, "server.sock"));

test("a long checkout name is shortened until the socket path fits", () => {
  const checkout = checkoutNamed("a".repeat(60));
  const home = homeOfLength(61);
  const dataDir = devDataDir(checkout, home);
  expect(dataDir).toMatch(new RegExp(`^${home}/\\.whaleshark-dev/a{4}-[0-9a-f]{12}$`));
  expect(socketBytes(dataDir)).toBe(maxSocketPathBytes);
});

test("a name cut at a dash loses the dash", () => {
  const dataDir = devDataDir(checkoutNamed("abc-defghij"), homeOfLength(61));
  expect(dataDir).toMatch(/\/abc-[0-9a-f]{12}$/);
  expect(socketBytes(dataDir)).toBeLessThan(maxSocketPathBytes);
});

test("a long home folder drops the name, and keeps the hash of 12 characters", () => {
  const dataDir = devDataDir(checkoutNamed("whaleshark"), homeOfLength(65));
  expect(dataDir).toMatch(/\/\.whaleshark-dev\/[0-9a-f]{12}$/);
  expect(socketBytes(dataDir)).toBeLessThanOrEqual(maxSocketPathBytes);
});

test("a home folder too long for any name fails with the path, its length and the limit", () => {
  const home = homeOfLength(70);
  const checkout = checkoutNamed("whaleshark");
  let message = "";
  try {
    devDataDir(checkout, home);
  } catch (error) {
    expect(error).toBeInstanceOf(SocketPathTooLong);
    message = (error as Error).message;
  }
  expect(message).toMatch(new RegExp(`${home}/\\.whaleshark-dev/[0-9a-f]{12}/server\\.sock`));
  expect(message).toContain("is 111 bytes");
  expect(message).toContain(`allows ${maxSocketPathBytes}`);
});

test("two checkouts with the same long name differ, even when the name is dropped", () => {
  const one = join(root, "one", "x".repeat(40));
  const two = join(root, "two", "x".repeat(40));
  mkdirSync(one, { recursive: true });
  mkdirSync(two, { recursive: true });
  for (const home of ["/home/user", homeOfLength(61), homeOfLength(65)]) {
    expect(devDataDir(one, home)).not.toBe(devDataDir(two, home));
  }
});

test.each([devServer, devDesktop])(
  "%s stops before doing anything when the socket path cannot fit",
  async (script) => {
    const runner = startProcess([script], { env: { HOME: homeOfLength(70) } });
    expect((await withTimeout(runner.exited, 20_000, "the runner to exit")).code).toBe(2);
    expect(runner.stderr()).toMatch(
      /\.whaleshark-dev\/[0-9a-f]{12}\/server\.sock", which is 111 bytes/,
    );
    expect(runner.stderr()).toContain(`allows ${maxSocketPathBytes}`);
    expect(runner.stdout()).toBe("");
  },
  30_000,
);

test("the development server never installs a service", async () => {
  const bin = join(root, "bin");
  const calls = join(root, "calls.txt");
  mkdirSync(bin);
  for (const name of ["systemctl", "loginctl"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\nexit 1\n`, {
      mode: 0o755,
    });
  }
  const env = isolatedEnvironment();
  const runner = startProcess([devServer], { env: { PATH: `${bin}:${env.PATH}` } });
  await runner.waitForLog(/^Listening on /m);
  runner.child.kill("SIGTERM");
  expect((await withTimeout(runner.exited, 5000, "the runner to exit")).code).toBe(0);
  expect(existsSync(calls) ? readFileSync(calls, "utf8") : "").toBe("");
  expect(existsSync(join(env.XDG_CONFIG_HOME ?? "", "systemd"))).toBe(false);
});
