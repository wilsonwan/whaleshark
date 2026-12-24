import { expect, test } from "vite-plus/test";
import {
  isForEveryDevice,
  maxPromptNameLength,
  maxSavedSettingValueBytes,
  promptFits,
  promptOfSetting,
  promptSettingName,
  promptsFit,
  readPrompt,
} from "./index.ts";

const review = { name: "Review", text: "Look for mistakes." };

test("a prompt is a setting of its own that follows the person", () => {
  const name = promptSettingName("a1");
  expect(promptOfSetting(name)).toBe("a1");
  expect(isForEveryDevice(name, review)).toBe(true);
  for (const other of ["theme", "prompt", "prompt/", "server.words/a1"])
    expect(promptOfSetting(other)).toBeUndefined();
});

test("only a value with a name and a text is a prompt", () => {
  expect(readPrompt({ ...review, later: 1 })).toEqual(review);
  for (const value of [
    null,
    "Review",
    { name: "Review" },
    { ...review, name: " " },
    { ...review, text: "\n" },
    { ...review, name: "n".repeat(maxPromptNameLength + 1) },
  ])
    expect(readPrompt(value)).toBeUndefined();
});

test("a prompt has the size that a server keeps, and all together leave room for settings", () => {
  const long = { name: "Long", text: "é".repeat(maxSavedSettingValueBytes / 2 - 100) };
  expect(promptFits(long)).toBe(true);
  expect(promptFits({ ...long, text: long.text + "é".repeat(100) })).toBe(false);
  expect(promptsFit(Array.from({ length: 16 }, () => long))).toBe(true);
  expect(promptsFit(Array.from({ length: 17 }, () => long))).toBe(false);
});
