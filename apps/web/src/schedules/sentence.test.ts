import { expect, test } from "vite-plus/test";
import examples from "./sentence-examples.json" with { type: "json" };
import { nameFrom, readSentence } from "./sentence";
import { templates } from "./template-list";

interface Example {
  text: string;
  days?: string;
  times?: string;
  minutes?: number;
  words: string | null;
  name?: string;
}

test.each(examples as Example[])("$text", ({ text, days, times, minutes, words, name }) => {
  const reading = readSentence(text);
  expect(reading ? text.slice(reading.start, reading.end) : null).toBe(words);
  expect(reading?.days?.join(" ")).toBe(days);
  expect(reading?.times?.join(" ")).toBe(times);
  expect(reading?.minutes).toBe(minutes);
  if (name) expect(nameFrom(text, reading)).toBe(name);
});

test("a name stays within its limit, on one line", () => {
  expect(Array.from(nameFrom("🐋".repeat(80), undefined))).toHaveLength(60);
  expect(nameFrom("\n\n  Say\twhat changed \r\nand why", undefined)).toBe("Say what changed");
});

test("no template says a time that would change the one it comes with", () => {
  expect(templates.filter((template) => readSentence(template.prompt))).toEqual([]);
});

test("only whole sentences near the start are read", () => {
  const long = " and look at the code".repeat(60);
  expect(readSentence("Every day at 9:00, go on" + long)).toBeUndefined();
  expect(readSentence("Every day at 9:00, go on. Look" + long)?.times).toEqual(["09:00"]);
});
