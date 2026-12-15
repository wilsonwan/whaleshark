import { expect, test } from "vite-plus/test";
import { branchNaming, type BranchNamingSettings } from "./branch-naming.ts";

const settings = (change: Partial<BranchNamingSettings> = {}): BranchNamingSettings => ({
  branchPrefix: "ws/",
  branchNaming: "prefix",
  branchInstructions: "",
  ...change,
});

test.each([
  ["add-search", "ws/add-search"],
  ["Add Search.\n", "ws/add-search"],
  ['"add-search"', "ws/add-search"],
  ["one two three four five six seven", "ws/one-two-three-four-five-six"],
  ["", undefined],
  ["…", undefined],
  ["Here it is:\nadd-search", undefined],
  ["I am sorry but I cannot name a branch for this task because it is unclear", undefined],
  ["x".repeat(2000), undefined],
])("a description %j becomes %j", (answer, name) => {
  expect(branchNaming(settings()).read(answer)).toBe(name);
});

test.each([
  ["feat/add-search", "feat/add-search"],
  ["Fix: Login timeout", "fix/login-timeout"],
  ["refactor / auth", "refactor/auth"],
  ["feature/add-search", undefined],
  ["add-search", undefined],
  ["fix/", undefined],
  ["fix/…", undefined],
])("a semantic answer %j becomes %j", (answer, name) => {
  expect(branchNaming(settings({ branchNaming: "semantic" })).read(answer)).toBe(name);
});

test("a custom answer stays as it is, and only its own instructions are added", () => {
  const naming = branchNaming(
    settings({ branchNaming: "custom", branchInstructions: 'Say "x" first' }),
  );
  expect(naming.read("42_Add.Search\n")).toBe("42_Add.Search");
  expect(naming.read("a\nb")).toBeUndefined();
  expect(naming.instructions).toContain(JSON.stringify('Say "x" first'));
  expect(branchNaming(settings({ branchInstructions: "Unused" })).instructions).not.toContain(
    "Unused",
  );
});

test("only a static prefix comes before the first words", () => {
  const first = (change: Partial<BranchNamingSettings>) =>
    branchNaming(settings(change)).fallback("Add search");
  expect(first({})).toBe("ws/add-search");
  expect(first({ branchNaming: undefined, branchInstructions: undefined })).toBe("ws/add-search");
  expect(first({ branchNaming: "semantic" })).toBe("add-search");
  expect(first({ branchNaming: "custom" })).toBe("add-search");
  expect(first({ branchNaming: "custom", branchInstructions: "Any" })).toBe("add-search");
});
