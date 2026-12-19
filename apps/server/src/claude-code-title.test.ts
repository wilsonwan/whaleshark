import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { claudeCodeAdapter, notInstalledText } from "./claude-code.ts";
import { messageOnly, readClaudeTitle } from "./claude-code-title.ts";
import { MemoryProcesses } from "./test-sessions.ts";
import { standIn, standInVersion } from "./test-setups.ts";
import { temporaryFolder } from "./test-support.ts";

test("a retry notification rejects the title even when a result follows", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  onTestFinished(home.remove);
  const adapter = claudeCodeAdapter({ locate: () => standIn(standInVersion, "title-retry") });
  await expect(
    adapter.title?.({
      text: "First",
      folder: home.path,
      env: { HOME: home.path, PATH: process.env.PATH ?? "" },
      processes: new MemoryProcesses(),
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("Claude Code could not write a title");
});

test("Claude Code checks the title choice before a single isolated prompt", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  onTestFinished(home.remove);
  const adapter = claudeCodeAdapter({ locate: () => standIn(standInVersion, "title-normal") });
  const write = (model: string) =>
    adapter.title!({
      text: "First",
      model,
      thinkingLevel: "medium",
      folder: home.path,
      env: { HOME: home.path, PATH: process.env.PATH ?? "" },
      processes: new MemoryProcesses(),
      signal: new AbortController().signal,
    });
  await expect(write("missing")).rejects.toThrow();
  await expect(write("stand-in-small")).rejects.toThrow();
  expect(await write("stand-in-large")).toBe("Task First");
  expect(JSON.parse(readFileSync(join(home.path, "title-calls"), "utf8"))).toMatchObject({
    model: "stand-in-large",
    effort: "medium",
    tools: "",
    persist: false,
  });
});

test("only an object with a single string title is unwrapped", () => {
  expect(readClaudeTitle('{"title":"Fix the test"}')).toBe("Fix the test");
  for (const raw of ['{"title":23}', '{"title":"x","extra":1}', "null", "Title: Plain text"]) {
    expect(readClaudeTitle(raw)).toBe(raw);
  }
});

test("a missing program fails the title without an agent check", async () => {
  let lookups = 0;
  const adapter = claudeCodeAdapter({
    locate: () => {
      lookups++;
      return undefined;
    },
  });
  await expect(
    adapter.title?.({
      text: "First",
      folder: "/nonexistent",
      env: {},
      processes: new MemoryProcesses(),
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow(notInstalledText);
  expect(lookups).toBe(1);
});

test("a branch name is the answer to the given instructions, as it is", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  onTestFinished(home.remove);
  const adapter = claudeCodeAdapter({ locate: () => standIn(standInVersion, "title-normal") });
  expect(
    await adapter.branchName?.({
      text: "First",
      instructions: "Name the task described in a branch",
      folder: home.path,
      env: { HOME: home.path, PATH: process.env.PATH ?? "" },
      processes: new MemoryProcesses(),
      signal: new AbortController().signal,
    }),
  ).toBe('{"title":"Task First"}');
  expect(JSON.parse(readFileSync(join(home.path, "title-calls"), "utf8"))).toMatchObject({
    instructions: [`Name the task described in a branch ${messageOnly}`],
    model: "haiku",
    tools: "",
    persist: false,
  });
});
