import { spawnSync } from "node:child_process";
import { mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";

test("pnpm lint reports a workspace violation outside the fixture ignore pattern", () => {
  const folder = mkdtempSync(join(tmpdir(), "lint-"));
  try {
    const file = join(folder, "unexplained.ts");
    copyFileSync(join(import.meta.dirname, "fixtures/unexplained.ts"), file);
    const result = spawnSync("pnpm", ["lint", file], { encoding: "utf8" });
    expect(result.stdout + result.stderr).toContain("workspace(suppression-reason)");
    expect(result.status).toBe(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
