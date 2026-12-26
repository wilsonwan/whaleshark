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
  expect(spokenUnits(reply, true)).toEqual([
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
  expect(spokenUnits(reply, false)).toContainEqual({ text: "const x 1.", leaf: 6 });
});

test("a link whose text is its address is said as a link, and marks are dropped", () => {
  expect(spokenUnits("Open <https://example.com/a>.", true)).toEqual([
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
