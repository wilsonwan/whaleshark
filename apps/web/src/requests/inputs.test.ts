import { expect, test } from "vite-plus/test";
import { namedInputs } from "./inputs";

const listed = (input: unknown) =>
  namedInputs(JSON.stringify(input))?.map(({ name, value }) => [name, value]);

test("every input is listed by its name, with what the tool works on first", () => {
  expect(
    listed({
      dryRun: false,
      limit: 5,
      note: "",
      label: null,
      file_path: "/x/a.txt",
      metadata: { url: "https://x", tags: ["a", "b"], edits: [{ old: "1" }, {}] },
    }),
  ).toEqual([
    ["File path", "/x/a.txt"],
    ["Dry run", "false"],
    ["Limit", "5"],
    ["Note", "(empty)"],
    ["Label", "null"],
    ["Metadata › url", "https://x"],
    ["Metadata › tags", "a\nb"],
    ["Metadata › edits › 1 › old", "1"],
    ["Metadata › edits › 2", "{}"],
  ]);
});

test("nothing below the deepest level is left out", () => {
  const deep = { a: { a: { a: { a: { a: { a: { a: { a: { end: 1 } } } } } } } } };
  expect(listed(deep)).toEqual([["A › a › a › a › a › a › a › a", '{"end":1}']]);
});

test("what is not a list of names is shown as it came", () => {
  for (const input of ["rm -rf x", '["a"]', '"a"', '{"cut": "of'])
    expect(namedInputs(input)).toBeNull();
  expect(listed(Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, i])))).toBe(
    undefined,
  );
});
