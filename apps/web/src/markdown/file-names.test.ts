import { describe, expect, test } from "vite-plus/test";
import { linkedFile, namedPieces } from "./file-names";

const named = (text: string, code = false) =>
  namedPieces(text, code).flatMap(({ text, file }) => (file ? [{ text, ...file }] : []));
const names = (text: string, code = false) => named(text, code).map(({ name }) => name);

describe("the names of files in a text", () => {
  test("are words with a folder or an ending, without the marks around them", () => {
    expect(names("See src/pay/client.ts, (docs/guide.md) and retry.ts.")).toEqual([
      "src/pay/client.ts",
      "docs/guide.md",
      "retry.ts",
    ]);
    expect(names("“./scripts/build” /work/shop/a.ts C:\\shop\\b.ts .github/ci.yml")).toEqual([
      "./scripts/build",
      "/work/shop/a.ts",
      "C:\\shop\\b.ts",
      ".github/ci.yml",
    ]);
  });

  test("recognise digit-leading media endings without picking up numbers", () => {
    expect(names("Watch clip.3gp and part.3GP. Skip v1.2 and part.3xx.")).toEqual([
      "clip.3gp",
      "part.3GP",
    ]);
  });

  test("skip closing tags but keep paths in angle brackets", () => {
    expect(names("Close </div> and </View.Title> then see /div and </tmp/report.md>")).toEqual([
      "/div",
      "/tmp/report.md",
    ]);
    expect(names("</details>", true)).toEqual([]);
  });

  test("may point at a line", () => {
    expect(named("src/a.ts:42, b.ts:7:3 c.ts#L12-L20 d.ts:5-9:")).toEqual([
      { text: "src/a.ts:42", name: "src/a.ts", line: 42 },
      { text: "b.ts:7:3", name: "b.ts", line: 7 },
      { text: "c.ts#L12-L20", name: "c.ts", line: 12 },
      { text: "d.ts:5-9", name: "d.ts", line: 5 },
    ]);
  });

  test("are not addresses, numbers or plain words", () => {
    expect(
      names("https://example.com/a.ts www.example.com/b 1.5 v2.0 and Makefile. Yes… x:3"),
    ).toEqual([]);
  });

  test("in code may have no ending when they stand alone", () => {
    expect(names("Makefile", true)).toEqual(["Makefile"]);
    expect(names("make all", true)).toEqual([]);
    expect(names("pnpm test src/a.test.ts", true)).toEqual(["src/a.test.ts"]);
  });

  test("leave the text as it was", () => {
    for (const text of ["", "no names", "(src/a.ts:3) then b.ts!", "a.ts"])
      expect(
        namedPieces(text)
          .map((piece) => piece.text)
          .join(""),
      ).toBe(text);
  });

  test("take little time in a long text without spaces", () => {
    const start = performance.now();
    namedPieces("a/".repeat(100_000));
    namedPieces("a.".repeat(100_000));
    namedPieces("(".repeat(100_000));
    namedPieces(")".repeat(100_000) + "x");
    expect(performance.now() - start).toBeLessThan(500);
  });
});

test("the address of a link names a file, or else is no file", () => {
  expect(linkedFile("src/a%20b.ts#L7")).toEqual({ name: "src/a b.ts", line: 7 });
  expect(linkedFile("file:///work/a.ts:9")).toEqual({ name: "/work/a.ts", line: 9 });
  expect(linkedFile("docs/guide.md#start")).toEqual({ name: "docs/guide.md" });
  for (const address of ["https://example.com", "#start", "//host/a", "javascript:alert(1)", ""])
    expect(linkedFile(address)).toBeNull();
});
