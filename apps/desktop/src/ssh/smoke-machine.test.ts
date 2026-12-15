import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { withSmokeMachine } from "./smoke-machine";
import { temporaryFolder } from "./test-support";

let root: string;
let remove: () => Promise<void>;
beforeEach(async () => ({ path: root, remove } = await temporaryFolder()));
afterEach(() => remove());

test("keeps the code of a check that failed", async () => {
  const code = await withSmokeMachine("/nonexistent", async () => 7, {
    env: { PATH: process.env.PATH },
    root,
    report: () => {},
  });
  expect(code).toBe(7);
});
