import { expect, test } from "vite-plus/test";
import { plainWords, readingGroups, spokenUnits } from "./speech";

const reply = `# Result

The build **passed** on [the runner](https://ci.example/run/1), see https://ci.example/log.

- First item
- Second item, with \`readAloud.start\`

| Test | Time |
| --- | --- |
| unit | 2 s |

\`\`\`ts
const x = 1;
\`\`\`

> Quoted line.

---

Done.`;

test("a reply is read as plain sentences, with a block for each stretch", () => {
  expect(spokenUnits(reply, true).map(({ text, leaf }) => ({ text, leaf }))).toEqual([
    { text: "Result.", leaf: 0 },
    { text: "The build passed on the runner, see a link.", leaf: 1 },
    { text: "First item.", leaf: 2 },
    { text: "Second item, with readAloud start.", leaf: 3 },
    { text: "Test, Time.", leaf: 4 },
    { text: "unit, 2 s.", leaf: 5 },
    { text: "Quoted line.", leaf: 7 },
    { text: "Done.", leaf: 8 },
  ]);
});

test("a code block is read when it is not skipped", () => {
  expect(spokenUnits(reply, false)[6]).toMatchObject({ text: "const x 1.", leaf: 6 });
});

test("a link whose text is its address is said as a link, and marks are dropped", () => {
  expect(spokenUnits("Open <https://example.com/a>.", true)).toMatchObject([
    { text: "Open a link.", leaf: 0 },
  ]);
  expect(plainWords("a | b ~~c~~ #d `e`")).toBe("a b c d e");
});

test("long stretches are cut at sentences, and groups keep to the limit", () => {
  const units = [
    { text: "One two. Three four. Five six.", leaf: 0 },
    { text: "Seven.", leaf: 1 },
  ];
  const groups = readingGroups(units, 12);
  expect(groups.flat().every((unit) => unit.text.length <= 12)).toBe(true);
  expect(
    groups
      .flat()
      .map((unit) => unit.text)
      .join(" "),
  ).toBe("One two. Three four. Five six. Seven.");
  const indexed = units.map((unit, index) => ({ ...unit, index }));
  expect(groups.flat().at(-1)).toEqual(indexed[1]);
  expect(readingGroups(units)).toEqual([indexed]);
  expect(readingGroups(units, 100, 1)).toEqual([[indexed[0]], [indexed[1]]]);
});

test("rendered UTF-16 ranges keep repeated words, link labels and table cells aligned after skipped code", () => {
  const parts = spokenUnits(
    "```\nhidden\n```\n\n🍎 **again**   [again](https://example.org) again\n\n| A | B |\n|---|---|\n| hi | hi |",
    true,
  );
  expect(parts[0]).toEqual({
    leaf: 1,
    text: "🍎 again again again.",
    words: [
      { start: 3, end: 8, renderStart: 3, renderEnd: 8 },
      { start: 9, end: 14, renderStart: 11, renderEnd: 16 },
      { start: 15, end: 20, renderStart: 17, renderEnd: 22 },
    ],
  });
  expect(parts.at(-1)?.words?.[1]).toEqual({ start: 4, end: 6, renderStart: 2, renderEnd: 4 });
});

test("a mid-paragraph start and a later request keep the original offsets", () => {
  const parts = spokenUnits("Heading\n\n" + "again ".repeat(3400) + "done", true);
  const groups = readingGroups(parts, 20000, 500, { unit: 1, offset: 6 });
  expect(groups).toHaveLength(2);
  const tail = groups[1]![0]!;
  expect(tail.index).toBe(1);
  expect(tail.offset).toBe(20004);
  expect(tail.words?.find((word) => word.start === tail.offset)?.renderStart).toBe(20004);
  expect(tail.text.endsWith("done.")).toBe(true);
});
