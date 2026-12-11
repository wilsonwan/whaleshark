import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { startAgentProcess } from "./agent-process.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-process-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("the process starts with the environment it is given, and nothing of the server's", async () => {
  let output = "";
  let ended = () => {};
  const done = new Promise<void>((resolve) => (ended = resolve));
  await startAgentProcess({
    command: process.execPath,
    args: ["-e", "process.stdout.write(JSON.stringify(process.env))"],
    env: { ONLY_THIS: "yes" },
    folder,
    sessionId: "s",
    log: () => {},
    rawLog: () => {},
    onOutput: (text) => (output += text),
    onExit: () => ended(),
  });
  await done;
  expect(JSON.parse(output)).toEqual({ ONLY_THIS: "yes" });
});
