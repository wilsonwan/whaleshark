import { setImmediate } from "node:timers/promises";
import { PassThrough } from "node:stream";
import { expect, test } from "vite-plus/test";
import { SdkProcess } from "./claude-code-process.ts";

test("the agent's output is paused once while the SDK reads more slowly than it comes, and resumed when it caught up", async () => {
  const calls: string[] = [];
  const driven = new SdkProcess({
    stdin: new PassThrough(),
    close: async () => {},
    pauseOutput: () => calls.push("pause"),
    resumeOutput: () => calls.push("resume"),
  });
  driven.writeLine("short");
  expect(calls).toEqual([]);
  const line = "x".repeat(driven.stdout.writableHighWaterMark);
  driven.writeLine(line);
  driven.writeLine(line);
  expect(calls).toEqual(["pause"]);
  driven.stdout.resume();
  while (calls.length < 2) await setImmediate();
  expect(calls).toEqual(["pause", "resume"]);
  driven.writeLine(line);
  expect(calls).toEqual(["pause", "resume", "pause"]);
});
