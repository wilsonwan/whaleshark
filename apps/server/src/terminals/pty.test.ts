import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { spawn } from "node-pty";
import { describe, expect, test } from "vite-plus/test";

describe("node-pty", () => {
  test("loads its prebuilt add-on, with no install script run, and runs a program", async () => {
    const folder = dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
    expect(existsSync(join(folder, "build"))).toBe(false);
    expect(
      existsSync(join(folder, "prebuilds", `${process.platform}-${process.arch}`, "pty.node")),
    ).toBe(true);
    const pty = spawn("/bin/sh", ["-c", "printf ready; exit 7"], { cols: 80, rows: 24 });
    let output = "";
    pty.onData((data) => (output += data));
    const exit = await new Promise<number>((resolve) =>
      pty.onExit(({ exitCode }) => resolve(exitCode)),
    );
    expect(exit).toBe(7);
    expect(output).toContain("ready");
  });
});
