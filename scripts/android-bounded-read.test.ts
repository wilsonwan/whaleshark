import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { readBounded } from "./android-bounded-read.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-bounded-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a file at the limit is read whole", () => {
  const path = join(root, "file");
  writeFileSync(path, "abcd");
  expect(readBounded(path, 4).toString()).toBe("abcd");
});

test("a file one byte over the limit is refused", () => {
  const path = join(root, "file");
  writeFileSync(path, "abcde");
  expect(() => readBounded(path, 4)).toThrow(/larger than 4 bytes/);
});
