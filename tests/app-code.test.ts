import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

// The tests of the Android app start these, and a change of the desktop app alone does not run them.
test.each(["android-computers.ts", "android-settings.ts"])(
  "%s starts without a browser",
  (file) => {
    const program = fileURLToPath(new URL(file, import.meta.url));
    const { status, stderr } = spawnSync("node", [program], { input: "", encoding: "utf8" });
    expect(status, stderr).toBe(0);
  },
  60_000,
);
