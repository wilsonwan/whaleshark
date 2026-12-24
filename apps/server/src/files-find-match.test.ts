import { maxFindPaths } from "@whaleshark/protocol";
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
});
