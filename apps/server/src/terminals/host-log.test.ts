import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { hostLogger, keptLogBytes, maxLogBytes } from "./host-log.ts";

let root: string | undefined;

afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe("the host's log", () => {
  test("appends stamped lines to a file only its owner reads", () => {
    root = mkdtempSync(join(tmpdir(), "ws-"));
    const path = join(root, "terminals.log");
    const log = hostLogger(path);
    log("one");
    log("two");
    const lines = readFileSync(path, "utf8").split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z one$/);
    expect(lines[1]).toMatch(/ two$/);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("past 2 MiB it keeps its last 1 MiB, from the start of a line", () => {
    root = mkdtempSync(join(tmpdir(), "ws-"));
    const path = join(root, "terminals.log");
    expect([maxLogBytes, keptLogBytes]).toEqual([2 * 1024 * 1024, 1024 * 1024]);
    writeFileSync(path, `${"x".repeat(99)}\n`.repeat(Math.ceil(maxLogBytes / 100)), {
      mode: 0o600,
    });
    const log = hostLogger(path);
    log("the last line");
    const text = readFileSync(path, "utf8");
    expect(text.length).toBeLessThanOrEqual(keptLogBytes);
    expect(text.length).toBeGreaterThan(keptLogBytes - 100);
    expect(text.startsWith("x")).toBe(true);
    expect(
      text
        .split("\n")
        .slice(0, -2)
        .every((line) => line === "x".repeat(99)),
    ).toBe(true);
    expect(text.endsWith(" the last line\n")).toBe(true);
  });
});
