import { expect, test } from "vite-plus/test";
import { cloneCommandExamples, withoutCloneCommand } from "./index.ts";

test.each(cloneCommandExamples)("$says: $text", ({ text, names }) => {
  expect(withoutCloneCommand(text)).toBe(names);
});
