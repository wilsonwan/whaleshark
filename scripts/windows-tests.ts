import { execFileSync } from "node:child_process";
import { runTests } from "./test-runner.ts";
import { discoverTestFiles } from "./test-shards.ts";

export const windowsTests = [
  "apps/desktop/src/startup.test.ts",
  "apps/desktop/src/server-connection-machines.test.ts",
  "apps/web/src/machines/connections.dom.test.tsx",
  "apps/desktop/src/ssh/entry.test.ts",
  "apps/desktop/src/ssh/failure.test.ts",
  "apps/desktop/src/ssh/machines.test.ts",
  "apps/desktop/src/setup/limits.test.ts",
  "apps/desktop/src/setup/idle.test.ts",
  "apps/desktop/src/ssh/windows-native.test.ts",
  "apps/desktop/src/ssh/windows.test.ts",
  "apps/desktop/src/ssh/windows-pipe.test.ts",
  "apps/desktop/src/setup/windows-setup.test.ts",
  "apps/web/src/machines/fields.test.ts",
  "apps/web/src/connection/ServerSetup.dom.test.tsx",
];

export const windowsServerTests = [
  "packages/local-server/src/",
  "apps/server/src/host-paths.test.ts",
  "apps/server/src/program.test.ts",
  "apps/server/src/lock.test.ts",
  "apps/server/src/data-dir.test.ts",
  "apps/server/src/program-tree.test.ts",
  "apps/server/src/test-support.test.ts",
];

function select(entries: readonly string[], files: readonly string[]) {
  if (!entries.length) throw new Error("No Windows tests selected.");
  return entries.flatMap((entry) => {
    const matches = files.filter((file) =>
      entry.endsWith("/") ? file.startsWith(entry) : file === entry,
    );
    if (!matches.length) throw new Error("No ordinary Windows tests match " + entry);
    return matches;
  });
}

export function serverFiles(
  entries: readonly string[] = windowsServerTests,
  files: readonly string[] = discoverTestFiles(process.cwd(), "win32"),
) {
  return [...new Set([...select(["packages/protocol/src/"], files), ...select(entries, files)])];
}

export async function runWindowsTests(
  args: readonly string[],
  platform: NodeJS.Platform,
  build = () => {
    execFileSync("pnpm", ["--filter", "@whaleshark/desktop", "build"], {
      stdio: "inherit",
      shell: true,
    });
  },
  run: (files: string[]) => Promise<number> = runTests,
) {
  const [mode] = args;
  if (args.length > 1 || (mode !== undefined && mode !== "server" && mode !== "desktop"))
    throw new Error("Usage: pnpm test:windows [desktop|server]");
  const files = discoverTestFiles(process.cwd(), "win32");
  const selected: string[] = [];
  if (mode !== "server") {
    if (platform !== "win32") throw new Error("The native SSH checks require Windows.");
    selected.push(...select(windowsTests, files));
    build();
  }
  if (mode !== "desktop") selected.push(...serverFiles(windowsServerTests, files));
  return run(selected);
}
