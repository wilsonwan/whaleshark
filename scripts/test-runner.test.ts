import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { removeTree, runTests, withCompileCache } from "./test-runner.ts";

describe("test runner shared compile cache", () => {
  test("creates one temporary folder outside home and removes it when the run fails", async () => {
    let created = "";
    await expect(
      withCompileCache(async (cacheDir) => {
        created = cacheDir;
        expect(existsSync(cacheDir)).toBe(true);
        expect(resolve(cacheDir).startsWith(resolve(homedir()))).toBe(false);
        const nested = join(cacheDir, "entry");
        mkdirSync(nested);
        const file = join(nested, "cache.bin");
        writeFileSync(file, "compiled");
        chmodSync(file, 0o444);
        chmodSync(nested, 0o555);
        chmodSync(cacheDir, 0o555);
        throw new Error("failing run");
      }, ""),
    ).rejects.toThrow("failing run");
    expect(existsSync(created)).toBe(false);
  });

  test("shares one compile cache across multiple isolated environments in a run and removes it on exit", async () => {
    const supportUrl = new URL("../apps/server/src/test-support.ts", import.meta.url).href;
    const seen: string[] = [];
    let created = "";
    await withCompileCache(async (cacheDir) => {
      created = cacheDir;
      for (let i = 0; i < 2; i++) {
        const result = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `
              import { isolatedEnvironment, removeIsolatedEnvironment } from ${JSON.stringify(supportUrl)};
              const env = isolatedEnvironment();
              process.stdout.write(env.NODE_COMPILE_CACHE ?? "");
              removeIsolatedEnvironment();
            `,
          ],
          { env: { ...process.env, WHALESHARK_COMPILE_CACHE: cacheDir }, encoding: "utf8" },
        );
        expect(result.status).toBe(0);
        seen.push(result.stdout);
      }
      expect(existsSync(cacheDir)).toBe(true);
    }, "");
    expect(seen).toEqual([created, created]);
    expect(existsSync(created)).toBe(false);
  });

  test("removeTree removes read-only trees and ignores missing paths without throwing", () => {
    const root = mkdtempSync(join(tmpdir(), "ws-remove-tree-"));
    const nested = join(root, "nested");
    mkdirSync(nested);
    const file = join(nested, "data");
    writeFileSync(file, "x");
    chmodSync(file, 0o444);
    chmodSync(nested, 0o555);
    chmodSync(root, 0o555);

    expect(() => removeTree(root)).not.toThrow();
    expect(existsSync(root)).toBe(false);
    expect(() => removeTree(root)).not.toThrow();
  });
});

test.skipIf(process.platform === "win32")(
  "tests run in the locale of the checks, whatever the computer's own",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "ws-test-locale-"));
    const seen = join(folder, "seen");
    writeFileSync(join(folder, "pnpm"), `#!/bin/sh\nprintf %s "$LC_ALL" > "${seen}"\n`, {
      mode: 0o755,
    });
    vi.stubEnv("PATH", `${folder}:${process.env.PATH}`);
    vi.stubEnv("LC_ALL", "de_DE.UTF-8");
    try {
      expect(await runTests([])).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(readFileSync(seen, "utf8")).toBe("en_US.UTF-8");
    removeTree(folder);
  },
);
