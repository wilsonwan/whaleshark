import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { devDataDir } from "./dev-instance.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-dev-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a checkout keeps its data folder across runs, outside the checkout", () => {
  const checkout = join(root, "whaleshark");
  mkdirSync(checkout);
  const dataDir = devDataDir(checkout, "/home/user");
  expect(devDataDir(checkout, "/home/user")).toBe(dataDir);
  expect(dataDir).toMatch(/^\/home\/user\/\.whaleshark-dev\/whaleshark-[0-9a-f]{12}$/);
});

test("two checkouts get different data folders, and a link to a checkout gets the same", () => {
  const one = join(root, "one", "whaleshark");
  const two = join(root, "two", "whaleshark");
  mkdirSync(one, { recursive: true });
  mkdirSync(two, { recursive: true });
  symlinkSync(one, join(root, "link"));
  expect(devDataDir(one, "/h")).not.toBe(devDataDir(two, "/h"));
  expect(devDataDir(join(root, "link"), "/h")).toBe(devDataDir(one, "/h"));
});
