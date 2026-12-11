import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vite-plus/test";
import { makeBundle, setUpFakeService } from "./bundle/test-bundle.ts";
import { parseCommand, runInstall, usage } from "./cli.ts";
import { entryPath, serverArgs } from "./paths.ts";
import { programDir, unitPath } from "./service.ts";
import {
  removeIsolatedEnvironment,
  startServer,
  temporaryFolder,
  withTimeout,
} from "./test-support.ts";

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
  expect(parseCommand(["rollback"])).toEqual({ name: "rollback", dryRun: false, json: false });
  expect(parseCommand(["rollback", "--dry-run", "--json"])).toEqual({
    name: "rollback",
    dryRun: true,
    json: true,
  });
  expect(parseCommand(["rollback", "--json"])).toEqual({
    name: "rollback",
    dryRun: false,
    json: true,
  });
  expect(parseCommand(["rollback", "--data-dir", "x"])).toHaveProperty("error");
  expect(parseCommand(["rollback", "extra"])).toHaveProperty("error");
  expect(parseCommand(["attach"])).toEqual({ error: "Unknown command: attach" });
});

test("the usage text names attach and rollback", () => {
  expect(usage).toContain(
    "  attach [--data-dir <path>]  Join standard input and output to the server's socket.\n",
  );
  expect(usage).toContain("  rollback [--dry-run] [--json]\n");
});

test("rollback from a checkout exits with 2", async () => {
  const command = startServer(["rollback", "--json"]);
  const { code } = await withTimeout(command.exited, 10_000, "rollback to exit");
  expect(code).toBe(2);
  expect(command.stderr()).toBe("Rollback works only on an installed server.\n");
  expect(command.stdout()).toBe("");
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

describe("install", () => {
  async function withFakeService(
    run: (root: string, fake: ReturnType<typeof setUpFakeService>) => void,
  ) {
    const { path: root, remove } = await temporaryFolder();
    try {
      run(root, setUpFakeService(root));
    } finally {
      await remove();
    }
  }

  test("the usage text says that a bundle is copied into the program folder", () => {
    expect(usage).toMatch(/From a bundle, first\s+copy the bundle into the program folder/);
  });

  test("from a checkout it installs the unit for the checkout's Node and entry", async () => {
    await withFakeService((root, { context }) => {
      const checkout = join(root, "checkout", "apps", "server", "src");
      mkdirSync(checkout, { recursive: true });
      expect(runInstall(join(checkout, "main.ts"), context)).toBe(0);
      expect(readFileSync(unitPath(context), "utf8")).toContain('"/opt/node/bin/node"');
      expect(existsSync(programDir(context))).toBe(false);
    });
  });

  test("from a bundle it copies the bundle and runs the unit through current", async () => {
    await withFakeService((root, { context }) => {
      const source = makeBundle(join(root, "bundle"));
      expect(runInstall(join(source.dir, "lib", "main.js"), context)).toBe(0);
      expect(readFileSync(unitPath(context), "utf8")).toContain(
        `"${programDir(context)}/current/node"`,
      );
    });
  });

  test("a bundle with an invalid manifest ends with code 4 and a message, and writes nothing", async () => {
    await withFakeService((root, { context, err }) => {
      const source = makeBundle(join(root, "bundle"));
      writeFileSync(join(source.dir, "bundle.json"), "{}");
      expect(runInstall(join(source.dir, "lib", "main.js"), context)).toBe(4);
      expect(err.join("\n")).toContain(join(source.dir, "bundle.json"));
      expect(existsSync(unitPath(context))).toBe(false);
      expect(existsSync(programDir(context))).toBe(false);
    });
  });
});
