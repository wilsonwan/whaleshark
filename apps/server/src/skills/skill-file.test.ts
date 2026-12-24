import { expect, test } from "vite-plus/test";
import { readSkillFile } from "./skill-file.ts";

const read = (...lines: string[]) => readSkillFile(["---", ...lines, "---", "# Text"].join("\n"));

test.each([
  [["name: tidy", "description: Clean up # later"], "Clean up"],
  [['description: "Say \\"hi\\": now"'], 'Say "hi": now'],
  [["description: 'It''s done'"], "It's done"],
  [["description: >-", "  One line", "  and more", "name: x"], "One line and more"],
  [["description: |", "  First", "", "  Second"], "First Second"],
  [["description: Goes on", "  below"], "Goes on below"],
  [["metadata:", "  description: Not this"], undefined],
])("%j is described as %s", (lines, description) => {
  expect(read(...lines).description).toBe(description);
});

test("a file without fields has neither name nor description", () => {
  expect(readSkillFile("# Only text\nname: no")).toEqual({ forPeople: true });
  expect(readSkillFile("")).toEqual({ forPeople: true });
});

test("a skill can be for the agent only", () => {
  expect(read("name: x", "user-invocable: false").forPeople).toBe(false);
});
