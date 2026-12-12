import { expect, test } from "vite-plus/test";
import { claudeCodeAdapter, notInstalledText } from "./claude-code.ts";
import { readClaudeTitle } from "./claude-code-title.ts";
import { MemoryProcesses } from "./test-sessions.ts";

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
