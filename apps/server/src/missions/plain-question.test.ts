import { expect, test } from "vite-plus/test";
import { plainQuestion, shortQuestion } from "./plain-question.ts";

const whole = (text: string) => [text, text] as const;

test.each<readonly [message: string, question: string | undefined]>([
  whole("Tin or tile: which do you want for the lid?"),
  whole("Would you like a big box or a small box?"),
  ["The box is glued.\n\nWhich colour should it have?\n", "Which colour should it have?"],
  [
    "The box is glued.\n\nWhich lid do you want?\n\n1. Tin\n2. Tile\n   with a rim\n",
    "Which lid do you want?\n\n1. Tin\n2. Tile\n   with a rim",
  ],
  whole("Which lid?\n- Tin\n- Tile"),
  whole("Which lid?\na) Tin\nb) Tile"),
  whole("Which lid?\n(1) Tin\n(2) Tile"),
  ["All is there.\n\n- What size?\n- What colour?", "- What size?\n- What colour?"],
  whole("Two things are open:\n- What size?\n- What colour?"),
  whole("**Would you like a lid?**"),
  whole("Would you like a lid (“tin”, or `tile?`)"),
  whole("_„Mit Deckel?“_"),
  whole("要盖子吗？"),
  whole("هل تريد غطاء؟"),
  whole("It has no lid yet.\nShall I make one?"),
  ["- glued\n- painted\nShall I make a lid?", "Shall I make a lid?"],
  ["## Lid\nShall I make one?", "Shall I make one?"],
  whole("Shall I follow [this plan](https://example.com/plan)?"),
  whole("Shall I put it on https://example.com?"),
  ["```\nmake lid\n```\nShall I run this?", "Shall I run this?"],
  ["Shall I make a lid? I did so, as it rains here.", undefined],
  ["Shall I make a lid?\n\nI made one.", undefined],
  ["Which lid?\n- Tin\n- Tile\n\nI took the tin.", undefined],
  ["The box has these parts:\n- a lid\n- a floor", undefined],
  ["I ran this:\n\n```sh\ntest -f lid?\n```", undefined],
  ["I ran this:\n\n```sh\ntest -f lid?", undefined],
  ["I ran this:\n\n    test -f lid?", undefined],
  ["Which lid?\n\n```\ntin\n```", undefined],
  ["The plan is at https://example.com/plan?", undefined],
  ["Read [the plan](https://example.com/plan?)", undefined],
  ["Done.", undefined],
  ["  \n", undefined],
  ["", undefined],
])("%j", (message, question) => {
  expect(plainQuestion(message)).toBe(question);
  expect(plainQuestion(message.replaceAll("\n", "\r\n"))).toBe(question);
});

test("a long question loses what comes before it first", () => {
  const before = "It is glued and dry. ".repeat(40);
  expect(shortQuestion(`${before}Shall I make a lid?`, 100)).toMatch(
    /^It is glued and dry\. .*Shall I make a lid\?$/u,
  );
  expect(shortQuestion("Shall I make a lid?", 100)).toBe("Shall I make a lid?");
  const endless = `Shall I make a lid ${"or a floor ".repeat(40)}?`;
  expect(Array.from(shortQuestion(endless, 100))).toHaveLength(100);
  expect(shortQuestion("好。".repeat(80) + "要盖子吗？", 20)).toMatch(/要盖子吗？$/u);
});
