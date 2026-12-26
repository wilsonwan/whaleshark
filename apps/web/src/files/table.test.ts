import { expect, test } from "vite-plus/test";
import { readTable } from "./table";

test.each([",", "\t"])("quoted fields, line endings and empty cells with %j", (s) => {
  expect(readTable(`\uFEFF"one${s}two"${s}"a""b"\r\n"first\r\nsecond"${s}\r${s}last\n`, s)).toEqual(
    {
      rows: [
        [`one${s}two`, 'a"b'],
        ["first\r\nsecond", ""],
        ["", "last"],
      ],
      more: false,
      moreRows: false,
    },
  );
});

test("only an extra row or column counts as more", () => {
  const row = Array(100).fill("x").join(",");
  const text = row + "\n" + "a\n".repeat(1999);
  expect(readTable(text, ",").more).toBe(false);
  const unfinished = readTable(row + ",extra\n" + "a\n".repeat(1998) + '"last', ",");
  expect(unfinished.more).toBe(true);
  expect(unfinished.moreRows).toBe(false);
  const tall = readTable(text + "z", ",");
  expect(tall.moreRows).toBe(true);
  expect(tall.rows).toHaveLength(2000);
  const wide = readTable(row + ',"a\nb"\nnext', ",");
  expect(wide.more).toBe(true);
  expect(wide.moreRows).toBe(false);
  expect(wide.rows[0]).toHaveLength(100);
  expect(wide.rows[1]).toEqual(["next"]);
});
