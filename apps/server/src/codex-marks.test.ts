import { expect, test } from "vite-plus/test";
import { codexMarks } from "./codex-marks.ts";

const checked = '::browser-complete{title="Checked the timetable"}';

test("only browser completions with a title leave steps, in message order", () => {
  const other = '::update-status{title="Changed" id_2="1"}';
  expect(codexMarks(checked)).toEqual(["Checked the timetable"]);
  expect(codexMarks(other)).toEqual([]);
  expect(codexMarks("::browser-complete{}")).toEqual([]);
  expect(codexMarks('::browser-complete{url="page"}')).toEqual([]);
  expect(codexMarks('::browser-complete{title="  "}')).toEqual([]);
  expect(
    codexMarks(
      `\n  ${checked}  \r\n\r\n${other}\n::browser-complete{ id="a" title="Read fares" n="2" }\n`,
    ),
  ).toEqual(["Checked the timetable", "Read fares"]);
});

test("quotes, braces and escapes in values belong to that value", () => {
  expect(
    codexMarks(
      String.raw`::browser-complete{note="title=\"other\"}" title="Read \"A\" in C:\\maps {1}"}`,
    ),
  ).toEqual(['Read "A" in C:\\maps {1}']);
});

test.each([
  "",
  "   \r\n",
  "std::vector{1}",
  "::<int>{}",
  "::vector{1}",
  "::note",
  '::note{value="unfinished}',
  '::note{value="one"next="two"}',
  String.raw`::note{value="\q"}`,
  "Mention " + checked,
  checked + " is the example",
  checked + "\nAnd here are the results.",
  "Example\n" + checked,
  checked + " " + checked,
  checked + "\n::malformed{a=1}",
  "`" + checked + "`",
  "```text\n" + checked + "\n```",
  "~~~\n" + checked + "\n~~~",
  "    " + checked,
  "\t" + checked,
])("leaves ordinary text and code alone in %j", (text) => {
  expect(codexMarks(text)).toBeUndefined();
});
