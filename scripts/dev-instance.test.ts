import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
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
import { devDataDir } from "./dev-instance.ts";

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

test("a checkout keeps its data folder across runs, outside the checkout", () => {
  const checkout = join(root, "whaleshark");
  mkdirSync(checkout);
  const dataDir = devDataDir(checkout, "/home/user");
  expect(devDataDir(checkout, "/home/user")).toBe(dataDir);
  expect(dataDir).toMatch(/^\/home\/user\/\.whaleshark-dev\/whaleshark-[0-9a-f]{12}$/);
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
