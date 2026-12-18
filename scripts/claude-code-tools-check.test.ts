import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  checkArguments,
  checkStorage,
  connected,
  settingsStamp,
  ToolsLog,
} from "./claude-code-tools-check.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-check-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the first init must have the matching dynamic connected server", () => {
  const init = (source: string, status: string) => ({
    session: "s",
    message: {
      type: "system",
      subtype: "init",
      mcp_servers: [{ name: "whaleshark", source, status }],
    },
  });
  const good = init("dynamic", "connected");
  expect(connected([good], "s")).toBe(true);
  expect(connected([good], "other")).toBe(false);
  expect(connected([init("user", "connected"), good], "s")).toBe(false);
  expect(connected([init("dynamic", "failed")], "s")).toBe(false);
});

test("checks every descendant's arguments including children of other threads", async () => {
  for (const pid of ["1", "2", "3"]) {
    mkdirSync(join(root, pid, "task", pid), { recursive: true });
    writeFileSync(join(root, pid, "task", pid, "children"), pid === "2" ? "3 " : "");
    writeFileSync(join(root, pid, "cmdline"), "program\0--argument");
  }
  mkdirSync(join(root, "1/task/4"));
  writeFileSync(join(root, "1/task/4/children"), "2 ");
  expect(await checkArguments(1, root)).toBe(3);
  for (const text of ["--mcp-config=abc", "a".repeat(43), ""]) {
    writeFileSync(join(root, "3/cmdline"), text);
    await expect(checkArguments(1, root)).rejects.toThrow("command line");
  }
});

test("detects a split process line and a secret across chunks in each file and the log", async () => {
  const log = new ToolsLog();
  log.push("Started the agent pro");
  log.push("cess 123 for session s1\n");
  expect(log.processes.get("s1")).toBe(123);
  mkdirSync(join(root, "logs"));
  const names = ["server.db", "server.db-wal", "logs/agents.log", "logs/agents.log.1"];
  for (const name of names) writeFileSync(join(root, name), "");
  await checkStorage(root, log);
  for (const name of names) {
    writeFileSync(join(root, name), "x".repeat(65533) + log.value);
    await expect(checkStorage(root, log)).rejects.toThrow("storage");
    writeFileSync(join(root, name), "");
  }
  log.push(log.value.slice(0, 3));
  log.push(log.value.slice(3));
  await expect(checkStorage(root, log)).rejects.toThrow("server log");
});

test("detects changes to the user's settings without opening them", () => {
  const env = { HOME: root };
  const stamp = settingsStamp(env);
  mkdirSync(join(root, ".claude"));
  writeFileSync(join(root, ".claude/settings.json"), "{}");
  expect(settingsStamp(env)).not.toBe(stamp);
  expect(settingsStamp({ CLAUDE_CONFIG_DIR: root })).toBe(stamp);
});
