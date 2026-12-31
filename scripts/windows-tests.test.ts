import { existsSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import { discoverTestFiles } from "./test-shards.ts";
import { runWindowsTests, serverFiles, windowsTests, windowsServerTests } from "./windows-tests.ts";

test("the focused run selects the native proof and only existing test files", () => {
  expect(windowsTests).toContain("apps/desktop/src/ssh/windows-native.test.ts");
  for (const path of windowsTests) expect(existsSync(path), path).toBe(true);
});

test("the full ordinary protocol and the ready server tests run together", () => {
  const files = discoverTestFiles(process.cwd(), "win32");
  const protocol = files.filter((file) => file.startsWith("packages/protocol/src/"));
  expect(protocol).toContain("packages/protocol/src/host-paths.test.ts");
  const future = "packages/protocol/src/nested/future.test.ts";
  const selected = serverFiles(windowsServerTests, [...files, future]);
  expect(selected).toEqual(
    expect.arrayContaining([
      ...protocol,
      future,
      "packages/local-server/src/local-server.test.ts",
      ...["host-paths", "program", "lock", "data-dir", "program-tree", "test-support"].map(
        (name) => "apps/server/src/" + name + ".test.ts",
      ),
    ]),
  );
  expect(selected).not.toContain("apps/server/src/folders.test.ts");
  expect(selected.some((file) => /\.(posix|deep)\.test\.ts$/.test(file))).toBe(false);
});

test("every entry and the protocol folder must match ordinary tests", () => {
  for (const entries of [
    [],
    ["apps/server/src/missing/"],
    ["apps/server/src/data-dir.posix.test.ts"],
    ["program.test.ts"],
  ])
    expect(() => serverFiles(entries)).toThrow(/No .*Windows tests/);
  expect(() => serverFiles(["a/"], ["a/example.test.ts"])).toThrow(/protocol/);
  expect(
    serverFiles(
      ["a/"],
      ["packages/protocol/src/example.test.ts", "a/nested/example.test.ts", "ab/other.test.ts"],
    ),
  ).toEqual(["packages/protocol/src/example.test.ts", "a/nested/example.test.ts"]);
});

test.each(["linux", "darwin", "win32"] as const)(
  "server mode on %s skips the build and returns the runner status",
  async (platform) => {
    const build = vi.fn();
    const run = vi.fn(async () => 9);
    expect(await runWindowsTests(["server"], platform, build, run)).toBe(9);
    expect(build).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledExactlyOnceWith(serverFiles());
  },
);

test.each(["desktop", undefined])("the desktop builds before testing in mode %s", async (mode) => {
  const build = vi.fn();
  const run = vi.fn(async () => 0);
  expect(await runWindowsTests(mode ? [mode] : [], "win32", build, run)).toBe(0);
  expect(build).toHaveBeenCalledOnce();
  expect(build.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]);
  expect(run).toHaveBeenCalledExactlyOnceWith(
    mode ? windowsTests : [...windowsTests, ...serverFiles()],
  );
});

test("bad arguments, the wrong desktop system and build failures prevent a test run", async () => {
  const build = vi.fn(() => {
    throw new Error("build failed");
  });
  const run = vi.fn(async () => 0);
  for (const args of [["unknown"], ["server", "desktop"]])
    await expect(runWindowsTests(args, "win32", build, run)).rejects.toThrow(/Usage/);
  await expect(runWindowsTests(["desktop"], "linux", build, run)).rejects.toThrow(
    /require Windows/,
  );
  await expect(runWindowsTests([], "win32", build, run)).rejects.toThrow("build failed");
  expect(run).not.toHaveBeenCalled();
});
