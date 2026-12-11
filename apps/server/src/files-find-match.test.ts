import { performance } from "node:perf_hooks";
import {
  encodeMessage,
  maxFindPaths,
  maxFrameLength,
  maxPathLength,
  methods,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { bestMatches } from "./files-find-match.ts";

describe("matching", () => {
  test("a name that holds the query beats a match spread over the folders", () => {
    expect(bestMatches(["docs/readme-old/notes.txt", "README.md"], "rdme")).toEqual([
      "README.md",
      "docs/readme-old/notes.txt",
    ]);
  });

  test("a name that starts with the query beats one that only holds it", () => {
    expect(bestMatches(["src/my-app.ts", "src/app.ts", "a/b/c/appendix.md"], "app")).toEqual([
      "src/app.ts",
      "a/b/c/appendix.md",
      "src/my-app.ts",
    ]);
  });

  test("among equals the shorter path comes first, then the lower one", () => {
    expect(bestMatches(["src/b.ts", "a/b.ts", "lib/b.ts", "x/y/b.ts"], "b")).toEqual([
      "a/b.ts",
      "lib/b.ts",
      "src/b.ts",
      "x/y/b.ts",
    ]);
    expect(bestMatches(["src/b.ts", "x/y/b.ts", "lib/b.ts", "a/b.ts"], "b")).toEqual([
      "a/b.ts",
      "lib/b.ts",
      "src/b.ts",
      "x/y/b.ts",
    ]);
  });

  test("case is ignored, and the query's characters must come in order", () => {
    expect(bestMatches(["Src/Main.TS", "src/nima.ts"], "MAIN")).toEqual(["Src/Main.TS"]);
    expect(bestMatches(["src/main.ts"], "nm")).toEqual([]);
    expect(bestMatches(["src/main.ts"], "s/m")).toEqual(["src/main.ts"]);
  });

  test("an empty query matches every file, shortest first", () => {
    expect(bestMatches(["ccc", "a", "bb"], "")).toEqual(["a", "bb", "ccc"]);
  });

  test("gives at most 50, the best of them, the same for the same listing and query", () => {
    const paths = Array.from(
      { length: 500 },
      (_, index) => `f${String(499 - index).padStart(3, "0")}`,
    );
    const found = bestMatches(paths, "f");
    expect(found).toHaveLength(maxFindPaths);
    expect(found).toEqual(
      Array.from({ length: 50 }, (_, index) => `f${String(index).padStart(3, "0")}`),
    );
    expect(bestMatches(paths, "f")).toEqual(found);
    expect(bestMatches([...paths].reverse(), "f")).toEqual(found);
  });

  test("a query that is a regular expression or an option is only text", () => {
    expect(bestMatches(["a.b", "axb", "--help", "-x"], ".")).toEqual(["a.b"]);
    expect(bestMatches(["a.b", "axb", "--help", "-x"], "--help")).toEqual(["--help"]);
  });

  test("matching 200,000 paths takes under a second", () => {
    const paths = Array.from(
      { length: 200_000 },
      (_, index) => `packages/module-${index % 97}/src/deep/folder/file-${index}.ts`,
    );
    const started = performance.now();
    const found = bestMatches(paths, "mod9file1");
    const elapsed = performance.now() - started;
    expect(found).toHaveLength(maxFindPaths);
    expect(elapsed).toBeLessThan(1000);
  });

  test("the largest result fits in one frame", () => {
    const longest = Array.from({ length: maxFindPaths }, (_, index) =>
      `${index}/`.padEnd(maxPathLength, "\u0001"),
    );
    const result = { paths: bestMatches(longest, ""), complete: false };
    expect(result.paths).toHaveLength(maxFindPaths);
    methods["files.find"].result.parse(result);
    expect(encodeMessage({ type: "reply", id: 1, result }).length).toBeLessThanOrEqual(
      maxFrameLength + 4,
    );
  });
});
