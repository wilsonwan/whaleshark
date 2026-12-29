import { expect, test } from "vite-plus/test";
import { gitTextRulesSchema, maxGitTextRulesBytes, projectGitTextSchema } from "./git-text.ts";
import { gitWriteMessageResultSchema, maxGitWrittenBodyLength } from "./git.ts";
import { projectChoicesMethods } from "./project-choices.ts";

test("rules are counted in bytes and hold line feeds and tabs, but no other control character", () => {
  const accepts = (text: string) => gitTextRulesSchema.safeParse(text).success;
  expect(accepts("")).toBe(true);
  expect(accepts("Start with TEA:\n\tIn English.")).toBe(true);
  expect(accepts("é".repeat(maxGitTextRulesBytes / 2))).toBe(true);
  expect(accepts("é".repeat(maxGitTextRulesBytes / 2) + "x")).toBe(false);
  for (const control of ["\r", "\0", "\u001b", "\u0085"])
    expect(accepts("a" + control)).toBe(false);
});

test("the choice of a project always has its rules, and is enough for a change", () => {
  const { params } = projectChoicesMethods["projects.setChoices"];
  for (const style of ["inherit", "repository", "conventional", "custom"] as const) {
    const change = { project: "p", gitText: { style, rules: "Start with TEA:" } };
    expect(params.parse(change)).toEqual(change);
  }
  expect(projectGitTextSchema.safeParse({ style: "custom" }).success).toBe(false);
  expect(params.safeParse({ project: "p", gitText: { style: "own", rules: "" } }).success).toBe(
    false,
  );
  expect(params.safeParse({ project: "p" }).success).toBe(false);
});

test("a body is never empty and has at most 4,000 characters, and the message stays one line", () => {
  const accepts = (body: unknown) =>
    gitWriteMessageResultSchema.safeParse({ message: "TEA: Add", body, generated: true }).success;
  expect(accepts(undefined)).toBe(true);
  expect(accepts("- One\n\t- Two")).toBe(true);
  expect(accepts("🌊".repeat(maxGitWrittenBodyLength))).toBe(true);
  for (const invalid of ["", "🌊".repeat(maxGitWrittenBodyLength) + "x", "a\rb", "a\0"])
    expect(accepts(invalid)).toBe(false);
  expect(
    gitWriteMessageResultSchema.safeParse({ message: "One\nTwo", generated: true }).success,
  ).toBe(false);
});
