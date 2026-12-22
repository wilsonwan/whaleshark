import { spawnSync } from "node:child_process";
import { mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";

vi.setConfig({ testTimeout: 30_000 });

test("pnpm lint reports a workspace violation outside the fixture ignore pattern", () => {
  const folder = mkdtempSync(join(tmpdir(), "lint-"));
  try {
    const files = ["unexplained.ts", "eslint.ts", "oxlint.ts"].map((name) => {
      const file = join(folder, name);
      copyFileSync(join(import.meta.dirname, "fixtures", name), file);
      return file;
    });
    const result = spawnSync("pnpm", ["lint", ...files], { encoding: "utf8" });
    const output = result.stdout + result.stderr;
    expect(output.match(/workspace\(suppression-reason\)/g)).toHaveLength(files.length);
    for (const file of files) expect(output).toContain(file);
    expect(result.status).toBe(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
