import { expect, test } from "vite-plus/test";
import { maxLoanLineBytes, readSent, type LoanSent } from "./loan-wire.ts";
import { maxItemText } from "./program/wire.ts";

const longest = (character: string): LoanSent => ({
  is: "items",
  loan: "A".repeat(16),
  items: [
    {
      n: 0x7fff_ffff,
      kind: "waiting",
      text: character.repeat(maxItemText),
      state: "failed",
      cut: true,
    },
  ],
  first: 0x7fff_ffff,
});

test("the longest item fits on a line, whatever its characters are", () => {
  const everyKind = [
    ...Array.from({ length: 0x3000 }, (_, code) => String.fromCharCode(code)),
    "\ud800",
    "\udfff",
    "\ufeff",
    "\uffff",
    "🪁",
    "\u{10ffff}",
  ];
  const bytesOf = (character: string) => Buffer.byteLength(JSON.stringify(character)) - 2;
  const worst = everyKind.reduce((a, b) => (bytesOf(b) > bytesOf(a) ? b : a));
  for (const character of [worst, '"', "🪁"]) {
    const line = Buffer.from(JSON.stringify(longest(character)));
    expect(line.length).toBeLessThanOrEqual(maxLoanLineBytes);
    expect(readSent(line)).toEqual(longest(character));
  }
});
