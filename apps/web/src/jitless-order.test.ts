import { afterEach, expect, test, vi } from "vite-plus/test";
import { buildAndParse, refuseCodeGeneration } from "./test/code-generation";

// Zod loads once per test file, so each import order has a file of its own.
afterEach(() => vi.unstubAllGlobals());

test("the setting holds when zod's core loads before it", async () => {
  const generated = refuseCodeGeneration();
  // The same file the protocol package's zod resolves to, so it is the same module.
  await import("../../../packages/protocol/node_modules/zod/v4/core/index.js");
  const holder = globalThis as { __zod_globalConfig?: object };
  const config = holder.__zod_globalConfig;
  expect(config).toBeDefined();
  await import("./jitless");
  expect(holder.__zod_globalConfig).toBe(config);
  await buildAndParse();
  expect(generated).toEqual([]);
});
