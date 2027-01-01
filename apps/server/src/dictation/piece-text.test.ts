import { maxPieceTextLength } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { pieceText, withoutFillers } from "./piece-text.ts";

describe("pieceText", () => {
  test("trims both ends and joins runs of white space into one space", () => {
    expect(pieceText("  hello \n\t world  ")).toBe("hello world");
    expect(pieceText("a  b")).toBe("a b");
  });

  test("cuts at 4,000 characters, counting code points", () => {
    expect(maxPieceTextLength).toBe(4000);
    expect(pieceText("a".repeat(4000))).toHaveLength(4000);
    expect(pieceText("a".repeat(4001))).toBe("a".repeat(4000));
    const emoji = pieceText("\u{1f600}".repeat(4001));
    expect(Array.from(emoji)).toHaveLength(4000);
    expect(emoji.endsWith("\u{1f600}")).toBe(true);
  });
});

test("remove only standalone English fillers, preserving punctuation, ordinary words and identifiers", () => {
  const clean = (text: string) => pieceText(withoutFillers(text, "en"));
  expect(clean("Um, open (uh) the UM… folder.")).toBe("open the folder.");
  expect(clean("Build, um, UH, um, please.")).toBe("Build, please.");
  expect(clean("uh, um... Uh!")).toBe("");
  const identifiers = "Summer drum thumb uh_2 um.ts obj.uh um-flag uh/ok üum umé";
  expect(clean(identifiers)).toBe(identifiers);
  expect(withoutFillers("Um dia, um livro.", "pt")).toBe("Um dia, um livro.");
  expect(withoutFillers("Um dia, um livro.", undefined)).toBe("Um dia, um livro.");
  expect(pieceText(withoutFillers("Hello, uh, world!", "en-US"))).toBe("Hello, world!");
});

test.each(["Um animal. Um hotel.", "Bitte um Information.", "Also um acht.", "Um."])(
  "keeps %s when recognition reports no language",
  (text) => {
    expect(withoutFillers(text, undefined)).toBe(text);
    expect(withoutFillers(text, "")).toBe(text);
  },
);

test.each([
  ["I was thinking, uh. Maybe we go.", "I was thinking. Maybe we go."],
  ["Is it done, uh?", "Is it done?"],
  ["That is it, um.", "That is it."],
  ["Ready, um, uh?!", "Ready?!"],
  ['"Um, yes" they said', '"yes" they said'],
  ["She said “uh, go.”", "She said “go.”"],
  ["She asked “Ready, uh?”", "She asked “Ready?”"],
  ["Go,um, now.", "Go, now."],
  ["Um. Open the door.", "Open the door."],
  ["Wait. Uh. Stop.", "Wait. Stop."],
])("removing a hesitation keeps sentence boundaries in %s", (text, expected) => {
  expect(pieceText(withoutFillers(text, "en"))).toBe(expected);
});

test.each([
  ["Um, add the .env file to .gitignore.", "add the .env file to .gitignore."],
  ["Uh, run git add . and commit", "run git add . and commit"],
  ["Um, set margin to .5 please", "set margin to .5 please"],
  ["Use the .NET, um, runtime", "Use the .NET, runtime"],
  ["Keep () and [] here, uh, please;", "Keep () and [] here, please;"],
  ["Open um .env, uh, then .gitignore", "Open .env, then .gitignore"],
])("only repairs spacing at the hesitation in %s", (text, expected) => {
  expect(withoutFillers(text, "en")).toBe(expected);
});

test.each(["", undefined])("uses English context only within the sentence for %s", (language) => {
  const text = "Um animal. Um, please open the window. Also um acht.";
  expect(withoutFillers(text, language)).toBe("Um animal. please open the window. Also um acht.");
  expect(withoutFillers(text, "de")).toBe(text);
});
