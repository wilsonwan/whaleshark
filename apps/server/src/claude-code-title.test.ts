import { plainText } from "./clean-text.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { claudeCodeAdapter, notInstalledText } from "./claude-code.ts";
import { claudeCodeTitle, messageOnly, readClaudeTitle } from "./claude-code-title.ts";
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
      clean: plainText,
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
  const processes = new MemoryProcesses();
  const starts = vi.spyOn(processes, "add");
  const write = (model: string) =>
    adapter.title!({
      clean: plainText,
      text: "First",
      model,
      thinkingLevel: "medium",
      folder: home.path,
      env: { HOME: home.path, PATH: process.env.PATH ?? "" },
      processes,
      signal: new AbortController().signal,
    });
  await expect(write("missing")).rejects.toThrow();
  await expect(write("stand-in-small")).rejects.toThrow();
  starts.mockClear();
  expect(await write("stand-in-large")).toBe("Task First");
  expect(starts).toHaveBeenCalledTimes(1);
  expect(JSON.parse(readFileSync(join(home.path, "title-calls"), "utf8"))).toMatchObject({
    model: "stand-in-large",
    effort: "medium",
    settings: [],
    safeMode: true,
    strict: true,
    tools: "",
    persist: false,
  });
});

test("the isolated title prompt can choose a different language without adding to the message", async () => {
  const home = await temporaryFolder();
  onTestFinished(home.remove);
  const adapter = claudeCodeAdapter({ locate: () => standIn(standInVersion, "title-normal") });
  const instructions = "Use Japanese.\nKeep punctuation.";
  await expect(
    adapter.title!({
      clean: plainText,
      text: "Only this message",
      instructions,
      folder: home.path,
      env: { HOME: home.path, PATH: process.env.PATH ?? "" },
      processes: new MemoryProcesses(),
      signal: new AbortController().signal,
    }),
  ).resolves.toBe("Task Only this message");
  const call = JSON.parse(readFileSync(join(home.path, "title-calls"), "utf8")) as {
    instructions: string[];
  };
  expect(call.instructions).toHaveLength(1);
  expect(call.instructions[0]).toContain(instructions);
  expect(call.instructions[0]).toContain('{"title":"..."}');
  expect(call.instructions[0]).not.toContain("Only this message");
  expect(call.instructions[0]).not.toContain("never tells which language");
});

test("Claude Code validates and cleans a piece in one private process", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  const folder = await temporaryFolder();
  onTestFinished(home.remove);
  onTestFinished(folder.remove);
  const adapter = claudeCodeAdapter({ locate: () => standIn(standInVersion, "title-swap") });
  const processes = new MemoryProcesses();
  const starts = vi.spyOn(processes, "add");
  expect(
    await adapter.cleanUp!({
      clean: plainText,
      text: "try vight now",
      model: "stand-in-large",
      thinkingLevel: "low",
      folder: folder.path,
      env: { HOME: home.path, PATH: process.env.PATH ?? "" },
      processes,
      signal: new AbortController().signal,
    }),
  ).toBe("try Vite now");
  expect(starts).toHaveBeenCalledTimes(1);
  expect(JSON.parse(readFileSync(join(home.path, "title-calls"), "utf8"))).toMatchObject({
    folder: folder.path,
    files: [],
    isolated: true,
    model: "stand-in-large",
    effort: "low",
    settings: [],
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
      clean: plainText,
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
      clean: plainText,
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

test("a program that keeps running is told to end as soon as its title is not wanted", async ({
  onTestFinished,
}) => {
  const home = await temporaryFolder();
  onTestFinished(home.remove);
  const controller = new AbortController();
  const title = claudeCodeTitle(
    {
      command: "/bin/bash",
      args: ["-c", "trap 'touch ended; exit' TERM; touch started; while :; do sleep 0.05; done"],
    },
    {
      clean: plainText,
      text: "First",
      folder: home.path,
      env: { HOME: home.path, PATH: process.env.PATH ?? "" },
      processes: new MemoryProcesses(),
      signal: controller.signal,
    },
  );
  const result = expect(title).rejects.toThrow();
  await expect.poll(() => existsSync(join(home.path, "started")), { timeout: 10_000 }).toBe(true);
  controller.abort();
  await expect.poll(() => existsSync(join(home.path, "ended")), { timeout: 1500 }).toBe(true);
  await result;
});

test.each(["commitText", "pullRequestText"] as const)(
  "%s has what is added after its own instructions, and without it only those",
  async (operation) => {
    const home = await temporaryFolder();
    onTestFinished(home.remove);
    const adapter = claudeCodeAdapter({ locate: () => standIn(standInVersion, "title-normal") });
    const told = async (added?: string) => {
      await adapter[operation]!({
        clean: plainText,
        text: "First",
        ...(added && { added }),
        folder: home.path,
        env: { HOME: home.path, PATH: process.env.PATH ?? "" },
        processes: new MemoryProcesses(),
        signal: new AbortController().signal,
      });
      const calls = readFileSync(join(home.path, "title-calls"), "utf8").trim().split("\n");
      return (JSON.parse(calls.at(-1)!) as { instructions: string[] }).instructions.join("");
    };
    const usual = await told();
    expect(usual.endsWith(messageOnly)).toBe(true);
    expect(await told("Start with TEA:")).toBe(usual + " Start with TEA:");
  },
);
