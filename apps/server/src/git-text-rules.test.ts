import type { ProjectGitText } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { gitTextInstructions, gitTextRules } from "./git-text-rules.ts";

const none = { style: "repository", rules: "" };
const styles = ["repository", "conventional", "custom"] as const;

test("the project's style counts with its own rules, and otherwise the computer's with its own", () => {
  for (const gitTextStyle of styles) {
    const settings = { gitTextStyle, gitTextRules: "Of the computer" };
    const computer = {
      style: gitTextStyle,
      rules: gitTextStyle === "custom" ? "Of the computer" : "",
    };
    expect(gitTextRules(undefined, settings)).toEqual(computer);
    expect(gitTextRules({ style: "inherit", rules: "Kept" }, settings)).toEqual(computer);
    for (const style of styles)
      expect(gitTextRules({ style, rules: "Of the project" }, settings)).toEqual({
        style,
        rules: style === "custom" ? "Of the project" : "",
      });
  }
  expect(gitTextRules(undefined, {})).toEqual(none);
});

test("own rules without a word are as if the repository was followed, also over the computer's", () => {
  const settings = { gitTextStyle: "custom", gitTextRules: "Of the computer" } as const;
  for (const rules of ["", " \n\t "]) {
    const project: ProjectGitText = { style: "custom", rules };
    expect(gitTextRules(project, settings)).toEqual(none);
    expect(gitTextRules(undefined, { ...settings, gitTextRules: rules })).toEqual(none);
  }
});

test("a template is explained before a chosen form and before own rules, which win over it", () => {
  const told = (style: (typeof styles)[number]) =>
    gitTextInstructions("pullRequestText", { style, rules: "Say TEA:" }, true)!;
  const alone = told("repository");
  expect(alone).toContain("Tick a box only when the message field shows that what it says is true");
  expect(told("conventional").startsWith(alone + "\n")).toBe(true);
  expect(told("custom").startsWith(alone + "\n")).toBe(true);
  expect(told("custom").slice(alone.length)).toContain("They win over everything above");
});

test("only a chosen form or own rules add to what a model is told", () => {
  for (const operation of ["commitText", "pullRequestText"] as const) {
    expect(gitTextInstructions(operation, { style: "repository", rules: "" })).toBeUndefined();
    const conventional = gitTextInstructions(operation, { style: "conventional", rules: "" });
    expect(conventional).toContain("`type(scope): what it does`");
    expect(conventional).toContain(
      "feat, fix, refactor, docs, test, perf, style, build, ci, chore, revert",
    );
    expect(
      gitTextInstructions(operation, { style: "custom", rules: 'Say "TEA:"\nfirst' }),
    ).toContain('"Say \\"TEA:\\"\\nfirst"');
  }
});
