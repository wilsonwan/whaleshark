import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, onTestFinished } from "vite-plus/test";
import { sdkTool, videoTool } from "./android-helpers.ts";
import { videoProgram } from "./video-program.ts";

test("helper discovery distinguishes SDK revisions, absent tools and mismatched video files", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-device-sdk-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const path = join(folder, "tool");
  writeFileSync(path, "fixture");
  expect(await sdkTool("adb", undefined, {}, true)).toMatchObject({
    state: "missing",
    running: true,
  });
  expect(await sdkTool("emulator", path, {}, false)).toMatchObject({ state: "unknown" });
  const status = async (version: string) => {
    writeFileSync(join(folder, "source.properties"), "Pkg.Revision = " + version);
    return sdkTool("adb", path, {}, false);
  };
  expect(await status("28.0.0")).toMatchObject({ state: "incompatible", installed: "28.0.0" });
  expect(await status("35.0.2")).toMatchObject({
    state: "ready",
    installed: "35.0.2",
    running: false,
  });
  expect(await videoTool(undefined, false)).toMatchObject({
    state: "missing",
    required: videoProgram.version,
  });
  expect(await videoTool(path, false)).toMatchObject({
    state: "incompatible",
    required: videoProgram.version,
  });
});
