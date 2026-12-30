import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporaryFolder } from "./test-support.ts";
import { removeEmptyTitleFolders } from "./title-queue.ts";
import { expect, test } from "vite-plus/test";
import {
  agentTitle,
  firstTitle,
  prefix,
  sharesScripts,
  title,
  titlePrompt,
} from "./session-title.ts";

test("blank instructions preserve each writer's defaults and custom titles still have one short line", () => {
  expect(titlePrompt(undefined)).toBe(title);
  expect(titlePrompt(" \t\n", "Existing prompt")).toBe("Existing prompt");
  const prompt = titlePrompt("Only one word.\nEnd with a period.");
  expect(prompt).toContain("Only one word.\nEnd with a period.");
  expect(prompt).toContain("single plain title");
  expect(prompt).toContain("Never answer");
  expect(agentTitle('Title: "Überprüfen."\nIgnore', true)).toBe("Überprüfen.");
  expect(agentTitle("🐋".repeat(101), true)).toBe("🐋".repeat(99) + "…");
});

test("custom titles keep quotation marks on the first line", () => {
  for (const quoted of ["“Fix search”", "‘Fix search’", '"Fix search"', "'Fix search'"]) {
    expect(agentTitle("\n  " + quoted + "\nCommentary", true)).toBe(quoted);
    expect(agentTitle(quoted)).toBe("Fix search");
  }
  expect(agentTitle('Title: "“Fix search”"', true)).toBe("“Fix search”");
  expect(agentTitle("**“Fix search”**", true)).toBe("“Fix search”");
});

test("quotation marks alone do not make a custom title", () => {
  for (const answer of ["“ ”", "‘\t’", '""', "' '", "**“ ”**", "“‘ ’”", "« »", "「　」"])
    expect(agentTitle(answer, true)).toBe("");
});

test("title inputs stop iterating at their code point limits", () => {
  function bounded(limit: number): string {
    const text = "🐋".repeat(limit + 1);
    return Object.defineProperty(Object(text), Symbol.iterator, {
      *value() {
        for (let i = 0; i < limit; i++) yield "🐋";
        throw new Error("Read past the title input limit");
      },
    });
  }
  expect(firstTitle(bounded(1000))).toBe("🐋".repeat(99) + "…");
  expect(prefix(bounded(2000), 2000)).toBe("🐋".repeat(2000));
  expect(agentTitle(bounded(10_000))).toBe("🐋".repeat(99) + "…");
});

test("the first title reads only the first thousand code points", () => {
  expect(firstTitle(" ".repeat(1000) + "x".repeat(99_000))).toBe("");
  expect(firstTitle(" ".repeat(999) + "🐋b")).toBe("🐋");
  expect(firstTitle("\n\n\nword")).toBe("word");
  expect(firstTitle("\u0000\u001f\u007f")).toBe("");
  expect(firstTitle(" \tA\u0000\u001f\u007fB\n\u00a0C\udc00🐋\ud800 ")).toBe("A B C�🐋�");
});

test("the cut keeps whole code points and prefers a space in the last forty only inside a word", () => {
  const whale = "🐋";
  expect(firstTitle(whale.repeat(100))).toBe(whale.repeat(100));
  expect(firstTitle(whale.repeat(101))).toBe(whale.repeat(99) + "…");
  expect(firstTitle("a".repeat(59) + " " + "b".repeat(99_940))).toBe("a".repeat(59) + "…");
  const earlier = "a".repeat(58) + " ";
  expect(firstTitle(earlier + "b".repeat(42))).toBe(earlier + "b".repeat(40) + "…");
  const whole = "a".repeat(79) + " " + "b".repeat(19);
  expect(firstTitle(whole + " c")).toBe(whole + "…");
  expect(firstTitle("x".repeat(98) + " ab")).toBe("x".repeat(98) + "…");
});

test.each([
  ['"**Title: Fix the reconnect test.**"', "Fix the reconnect test"],
  ["  \r\n \t\nTiTle: ‘Fix\u0001  this’.\rIgnored", "Fix this"],
  ["Title: “Fix this.”", "Fix this"],
  ["*'Fix this'*", "Fix this"],
  ["`A \ud800 test`", "A � test"],
  ["'unmatched…", "'unmatched…"],
  ["Ends..", "Ends."],
  ["Title: **.**\nOther", ""],
  ["\n".repeat(10_000) + "ignored", ""],
  ["\n".repeat(9999) + "🐋x", "🐋"],
  ["x".repeat(20_000), "x".repeat(99) + "…"],
])("clean the first non-empty answer line %#", (text, expected) => {
  expect(agentTitle(text)).toBe(expected);
});

test.each([
  ["打招呼", "hi", false],
  ["Issue 42: 导出所有笔记为 Markdown", "Issue 42: export all notes as Markdown", false],
  ["Исправить вход", "fix the login", false],
  ["修复登录错误", "修复登录页面的错误", true],
  ["設定を直す", "せっていをなおす", true],
  ["Fix 登录", "fix the 登录 page", true],
  ["Markdown export", "把所有笔记导出为 Markdown 文件", true],
  ["Réparer la connexion", "repare la connexion", true],
  ["Compute π", "compute pi", true],
])("the title %s for the message %s fits its scripts: %s", (title, message, fits) => {
  expect(sharesScripts(title, message)).toBe(fits);
});

test("only empty working folders with a generated title name are removed at restart", async ({
  onTestFinished,
}) => {
  const root = await temporaryFolder();
  onTestFinished(root.remove);
  for (const name of [
    "session-title-ABC123",
    "session-title-other",
    "session-title-999999",
    "another-folder",
  ]) {
    mkdirSync(join(root.path, name));
  }
  writeFileSync(join(root.path, "session-title-999999", "file"), "kept");
  await removeEmptyTitleFolders(root.path);
  expect(readdirSync(root.path).sort()).toEqual([
    "another-folder",
    "session-title-999999",
    "session-title-other",
  ]);
});
