import { describe, expect, test, vi } from "vite-plus/test";
import { parseCommand } from "./cli.ts";
import { startServer, withTimeout } from "./test-support.ts";

// Each test starts real server processes, which can be slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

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
