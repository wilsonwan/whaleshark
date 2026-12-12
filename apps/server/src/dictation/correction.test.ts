import { expect, test, vi } from "vite-plus/test";
import { commonWords } from "./common-words.ts";
import { vocabulary, type Spelling } from "./correction.ts";
import * as distance from "./distance.ts";
import { pieceText } from "./piece-text.ts";

function correct(text: string, ...terms: (string | Spelling)[]) {
  return vocabulary(
    terms.map((term) => (typeof term === "string" ? { term, heardAs: [] } : term)),
  ).correct(text);
}

test("longer explicit spellings win, then the leftmost, and replacements are final", () => {
  const entries = [
    { term: "Go", heardAs: ["to", "on the", "go now"] },
    { term: "Whaleshark", heardAs: ["the big blue fish", "on the go", "go now please"] },
    { term: "Stop", heardAs: ["go"] },
  ];
  expect(correct("On the GO now please, to the big blue fish!", ...entries)).toBe(
    "Whaleshark now please, Go Whaleshark!",
  );
  expect(correct("on THE big blue fish", ...entries)).toBe("on Whaleshark");
  expect(correct("on, the go", ...entries)).toBe("on, the Stop");
  expect(correct("go", ...entries)).toBe("Stop");
});

test("only a single internal joiner is part of a word and punctuation ends a window", () => {
  const entry = {
    term: "OK",
    heardAs: ["don't", "main.rs", "transcribe-cpp", "packages/protocol", "a_b", "read me"],
  };
  expect(correct("Don't, MAIN.rs. (transcribe-cpp) packages/protocol! A_B? read me.", entry)).toBe(
    "OK, OK. (OK) OK! OK? OK.",
  );
  expect(correct("read-me read: me a__b main..rs", entry)).toBe("read-me read: me a__b main..rs");
  expect(correct("whale, shark. whale/shark whale-shark", "Whaleshark")).toBe(
    "whale, shark. Whaleshark Whaleshark",
  );
  expect(correct("whale shark", "Whaleshark")).toBe("Whaleshark");
  expect(correct("  a\nword!")).toBe("  a\nword!");
});

test("common words need exact keys and short terms need explicit spellings", () => {
  expect(commonWords.size).toBe(5000);
  expect(correct("wonder. WONDER!", "Wunder")).toBe("wonder. WONDER!");
  expect(correct("wonder", "WonDer")).toBe("WonDer");
  expect(correct("go. node. no de. noad!", { term: "Node", heardAs: ["noad"] }, "Go")).toBe(
    "go. node. no de. Node!",
  );
  expect(correct("github, GIT HUB! base ui. well shark?", "GitHub", "Base UI", "Whaleshark")).toBe(
    "GitHub, GitHub! Base UI. Whaleshark?",
  );
  expect(correct("m a g i c", "MAGIC")).toBe("m a g i c");
  expect(correct("123 456. 123457. one two.", { term: "123456", heardAs: ["one two"] })).toBe(
    "123 456. 123457. 123456.",
  );
});

test("codes include alternates and ignore digits, distance counts digits and Unicode code points", () => {
  expect(correct("S1hock", "Shock")).toBe("Shock");
  expect(correct("hell𐐀", "Hello")).toBe("Hello");
  expect(correct("shmith", "Smith")).toBe("Smith");
  expect(correct("dockar2. dockxr2. docker32.", "Docker2")).toBe("Docker2. dockxr2. Docker2.");
  expect(correct("helo. heloo. hollo. hollooo. hlo.", "Hello")).toBe(
    "Hello. Hello. Hello. hollooo. hlo.",
  );
  expect(correct("hell𐐀", "Hell𐐂")).toBe("Hell𐐂");
  expect(correct("je2t. jet.", "Jet22")).toBe("je2t. jet.");
  expect(correct("红 色苹果树", "红色苹果树")).toBe("红色苹果树");
});

test("ambiguous windows and overlapping matches to different terms stay unchanged", () => {
  expect(correct("whale shark", "Whaleshark", "Whale Shark")).toBe("whale shark");
  expect(
    correct("whale shark", { term: "Whaleshark", heardAs: ["whale shark"] }, "Whale Shark"),
  ).toBe("Whaleshark");
  expect(correct("red board game", "RedBoard", "BoardGame")).toBe("red board game");
  expect(correct("red board game", "RedBoard", "Red Board", "BoardGame")).toBe("red board game");
  expect(correct("GitHub", "GitHub")).toBe("GitHub");
  expect(correct("(.gitignore) and Notepad++!", ".gitignore", "Notepad++")).toBe(
    "(.gitignore) and Notepad++!",
  );
});

test("a preferred spelling takes priority over a shorter heard spelling", () => {
  const editor = { term: "Visual Studio Code", heardAs: ["visual studio"] };
  expect(correct("Visual Studio Code, visual studio!", editor)).toBe(
    "Visual Studio Code, Visual Studio Code!",
  );
});

test("a preferred spelling separated by punctuation is protected from sound matches", () => {
  expect(correct("GitHub (2), github!", "GitHub (2)")).toBe("GitHub (2), GitHub (2)!");
});

test("within one term distance wins, then length", () => {
  expect(correct("github i", "GitHubA")).toBe("GitHubA");
  expect(correct("githu a", "GitHub")).toBe("githu a");
  expect(correct("githu b", "GitHub")).toBe("GitHub");
  expect(correct("github a", "GitHub")).toBe("GitHub a");
  expect(correct("git hub a", "GitHubA")).toBe("GitHubA");
  expect(correct("githab a", "GitHub")).toBe("GitHub a");
});

test("piece text normalises before replacement and cuts the corrected result at 4,000", () => {
  const { correct } = vocabulary([
    { term: "New", heardAs: ["two words"] },
    { term: "Longer", heardAs: ["x"] },
  ]);
  const prefix = "q".repeat(3995) + " ";
  expect(pieceText(prefix + "two\n  words!", correct)).toBe(prefix + "New!");
  expect(pieceText(prefix + "x", correct)).toBe(prefix + "Long");
});

test("a 4,000 character piece compares only candidates with a shared code among 1,000 terms", () => {
  const terms = Array.from({ length: 998 }, (_, i) => ({ term: "Tetra" + i, heardAs: [] }));
  const { correct } = vocabulary([
    ...terms,
    { term: "Dockas", heardAs: [] },
    { term: "Docker", heardAs: [] },
  ]);
  const spy = vi.spyOn(distance, "editDistance");
  try {
    const piece = "dockar. ".repeat(500);
    expect(piece).toHaveLength(4000);
    expect(correct(piece)).toBe("Docker. ".repeat(500));
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("1,000 long terms sharing one code do bounded work on a 4,000 character piece", () => {
  const terms = Array.from({ length: 1000 }, (_, i) => ({
    term: "a" + "0".repeat(60) + String(i).padStart(3, "0"),
    heardAs: [],
  }));
  const { correct } = vocabulary(terms);
  const piece = ("a" + "9".repeat(14) + " ").repeat(250);
  expect(piece).toHaveLength(4000);
  const spy = vi.spyOn(distance, "editDistance");
  try {
    expect(correct(piece)).toBe(piece);
    expect(spy.mock.calls.length).toBe(0);
  } finally {
    spy.mockRestore();
  }
});

test("a distance over the limit stops before reading the rest of the window", () => {
  const pattern = distance.patternOf(Array.from("abcde"));
  const window = Array.from("vwxyz");
  const read = vi.spyOn(pattern.masks, "get");
  expect(distance.editDistance(pattern, window, 1)).toBe(2);
  expect(read).toHaveBeenCalledTimes(2);
  expect(distance.editDistance(pattern, Array.from("acdef"), 2)).toBe(2);
});

test.each([31, 32, 33, 63, 64])(
  "distance counts edits across the bits of a %i-point term",
  (length) => {
    const points = Array.from("a".repeat(30) + "𐐀" + "b".repeat(length - 31));
    const pattern = distance.patternOf(points);
    expect(distance.editDistance(pattern, points, 0)).toBe(0);
    expect(distance.editDistance(pattern, points.slice(1), 1)).toBe(1);
    expect(distance.editDistance(pattern, ["c", ...points], 1)).toBe(1);
    expect(distance.editDistance(pattern, [...points.slice(0, -1), "c"], 1)).toBe(1);
    expect(distance.editDistance(pattern, Array.from("z".repeat(length)), length)).toBe(length);
  },
);
