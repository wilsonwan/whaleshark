import { readFileSync } from "node:fs";
import { afterAll, describe, expect, test, vi } from "vite-plus/test";
import { parseCommand } from "./cli.ts";
import { entryPath, serverArgs } from "./paths.ts";
import { removeIsolatedEnvironment, startServer, withTimeout } from "./test-support.ts";

// Each test starts real server processes, which can be slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

afterAll(removeIsolatedEnvironment);

describe("usage errors exit with code 2 and print the usage text", () => {
  test.each([
    ["no command", []],
    ["an unknown command", ["serve"]],
    ["an unknown option", ["run", "--port", "80"]],
    ["a missing option value", ["run", "--data-dir"]],
    ["an option the command does not take", ["install", "--data-dir", "/tmp/x"]],
  ])("%s", async (_, args) => {
    const command = startServer(args);
    const { code } = await withTimeout(command.exited, 10_000, "the command to exit");
    expect(code).toBe(2);
    expect(command.stderr()).toContain("Usage: pnpm server <command> [options]");
    expect(command.stderr()).toContain("Exiting with code 2");
  });
});

test("commands parse their options", () => {
  expect(parseCommand(["run"])).toEqual({ name: "run", dataDir: undefined });
  expect(parseCommand(["run", "--data-dir", "x"])).toEqual({ name: "run", dataDir: "x" });
  expect(parseCommand(["status", "--data-dir=y"])).toEqual({ name: "status", dataDir: "y" });
  expect(parseCommand(["install"])).toEqual({ name: "install" });
  expect(parseCommand(["uninstall"])).toEqual({ name: "uninstall" });
  expect(parseCommand(["run", "--data-dir", ""])).toHaveProperty("error");
  expect(parseCommand(["run", "extra"])).toHaveProperty("error");
});

test("every way the server is started runs Node with --disable-sigusr1", () => {
  expect(serverArgs(["run"])).toEqual(["--disable-sigusr1", entryPath, "run"]);
  const root = JSON.parse(
    readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  ) as {
    scripts: Record<string, string>;
  };
  expect(root.scripts.server).toBe("node --disable-sigusr1 apps/server/src/main.ts");
});

test("a command started by a test reaches only the fake service manager", async () => {
  const command = startServer(["install"]);
  const { code } = await withTimeout(command.exited, 10_000, "install to exit");
  expect(code).toBe(1);
  expect(command.stderr()).toMatch(/test fake/);
});
