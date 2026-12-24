import { setImmediate } from "node:timers/promises";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { expect, test } from "vite-plus/test";
import { isolatedClaudeProcess, SdkProcess } from "./claude-code-process.ts";
import { MemoryProcesses } from "./test-sessions.ts";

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

test("a line that holds a bare value never reaches the Agent SDK of an isolated query", async () => {
  const lines = ["null", "0", '"text"', '{"type":"result"}'];
  const child = isolatedClaudeProcess(
    { command: "/usr/bin/printf", args: ["%s\\n", ...lines] },
    { env: {}, folder: "/", processes: new MemoryProcesses() },
  );
  const { stdout } = child.spawn({
    command: "",
    args: [],
    env: {},
    signal: new AbortController().signal,
  });
  expect(await text(stdout)).toBe('{"type":"result"}\n');
  await child.close();
});
