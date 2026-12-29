import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { temporaryFolder } from "../apps/server/src/test-support.ts";
import { debuggingPort, touchedText, whyNoApp } from "./speed-app.ts";

test("says why the app cannot be timed", async () => {
  const { path, remove } = await temporaryFolder();
  onTestFinished(remove);
  expect(whyNoApp(path, "darwin")).toMatch(/only on Linux\.$/);
  expect(whyNoApp(path, "linux")).toMatch(/not built here\. Run pnpm build first\.$/);
  for (const [folder, file] of [
    ["apps/desktop/dist", "main.cjs"],
    ["apps/web/dist", "index.html"],
  ] as const) {
    mkdirSync(join(path, folder), { recursive: true });
    writeFileSync(join(path, folder, file), "");
  }
  expect(whyNoApp(path, "linux")).toBeUndefined();
});

test("says what the counts of the app leave out", () => {
  const text = touchedText([1, 5, 2].map((count) => ({ "messages changed in the chat": count })));
  expect(text).toMatch(/^messages changed in the chat +2$/m);
  expect(text).toContain("not what React worked out");
});

test.each(["stdout", "stderr"])("finds the port of the app in its %s", async (output) => {
  const said = "Starting\\nDevTools listening on ws://127.0.0.1:4321/devtools/browser/1\\n";
  const app = spawn(process.execPath, ["-e", `process.${output}.write("${said}")`], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  expect(await debuggingPort(app)).toBe(4321);
});

test("says what an app that ended wrote to both outputs", async () => {
  const app = spawn(process.execPath, ["-e", `console.log("One"); console.error("Two")`], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  await expect(debuggingPort(app)).rejects.toThrow("The app ended by itself:\nOne\nTwo\n");
});
