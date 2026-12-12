import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  home,
  root,
  start,
  stop,
  socketPath,
  useSessionServers,
} from "../apps/server/src/test-session-server.ts";
import { CheckView, connectToServer } from "./claude-code-check.ts";
import { comparePiFiles, exercisePi, piHashes, piHistory, resumed } from "./pi-check.ts";
import type { TimelineItem } from "../packages/protocol/src/index.ts";

useSessionServers();

test("the six manual checks work through the test entry, including a server restart", async () => {
  const lines: string[] = [];
  let close: (() => Promise<void>) | undefined;
  const open = async () => {
    await close?.();
    const server = await start("pi");
    const view = new CheckView();
    const connection = await connectToServer(socketPath, view, "pi-stand-in-check");
    close = async () => {
      connection.close();
      await stop(server);
    };
    const { client } = connection;
    view.applyEntities((await client.call("directory.subscribe", {})).entities);
    return { client, view };
  };
  try {
    await exercisePi(root, open, (text) => lines.push(text));
  } finally {
    await close?.();
  }
  expect(lines).toEqual([
    "Pi 1.10.0 ready with full access enforced by the agent",
    "Passed reply",
    "Passed command",
    expect.stringMatching(/^Passed stop in /),
    "Passed edit",
    "Passed resume",
    "Passed untrusted context",
    "Passed untrusted session storage",
  ]);
}, 20000);

test("file checks identify each changed file without printing secrets or hashes", async () => {
  const before = await piHashes(home);
  const lines: string[] = [];
  expect(comparePiFiles(before, before, (text) => lines.push(text))).toBe(true);
  const files = ["settings.json", "auth.json", "trust.json", "mcp.json"];
  for (const name of files) await writeFile(join(home, name), "synthetic-private");
  const after = await piHashes(home);
  expect(comparePiFiles(before, after, (text) => lines.push(text))).toBe(false);
  expect(lines).toEqual([
    ...files.map((name) => name + " unchanged"),
    ...files.map((name) => name + " changed"),
  ]);
  await writeFile(join(home, "auth.json"), "replacement");
  expect(comparePiFiles(after, await piHashes(home), () => {})).toBe(false);
});

test("the report counts dropped types and tools, and names a resumed session once", () => {
  const output: string[] = [];
  const log = [
    { type: "response", command: "get_state", success: true, data: { sessionId: "s" } },
    { piDropped: "tool_execution_end", toolName: "x", args: "secret" },
  ]
    .map((record) => "time session " + JSON.stringify(record))
    .join("\n");
  piHistory([log, log], (line) => output.push(line));
  expect(output).toEqual([
    'Pi history IDs "s"',
    'Dropped record "tool_execution_end" × 2',
    'Dropped tool "x" × 2',
  ]);
});

test("resume fails on missing or repeated history and a missing word", () => {
  const before: TimelineItem = {
    kind: "agent",
    id: "a",
    seq: 1,
    rev: 1,
    time: 1,
    text: "hello",
    model: null,
    author: "Pi",
    streaming: false,
  };
  const user: TimelineItem = { kind: "user", id: "b", seq: 2, rev: 2, time: 2, text: "question" };
  const answer = { ...before, id: "c", seq: 3, text: "blue" };
  expect(resumed([before], [before, user, answer])).toBe(true);
  expect(resumed([before], [user, answer])).toBe(false);
  expect(resumed([before], [before, user, before, answer])).toBe(false);
  expect(resumed([before], [before, user, { ...answer, text: "red" }])).toBe(false);
});
