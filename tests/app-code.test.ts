import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vite-plus/test";

// The tests of the Android app start these, and a change of the desktop app alone does not run them.
test.concurrent.each(["android-computers.ts", "android-settings.ts"])(
  "%s starts without a browser",
  async (file) => {
    const program = fileURLToPath(new URL(file, import.meta.url));
    const running = promisify(execFile)("node", [program]);
    running.child.stdin?.end();
    await expect(running).resolves.toBeDefined();
  },
  60_000,
);
