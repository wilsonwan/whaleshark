import { expect, test } from "vite-plus/test";
import { windowOptions } from "./window";
test("isolates the renderer and loads the sandboxed preload", () => {
  expect(windowOptions("/bundle/preload.cjs", false).webPreferences).toEqual({
    preload: "/bundle/preload.cjs",
    additionalArguments: [],
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  });
});
