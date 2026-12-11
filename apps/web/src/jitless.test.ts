import { afterEach, expect, test, vi } from "vite-plus/test";
import { buildAndParse, refuseCodeGeneration } from "./test/code-generation";

// Zod loads once per test file, so each import order has a file of its own.
afterEach(() => vi.unstubAllGlobals());

test("the protocol's schemas load and parse without generating code", async () => {
  const generated = refuseCodeGeneration();
  await import("./jitless");
  await buildAndParse();
  expect(generated).toEqual([]);
});
