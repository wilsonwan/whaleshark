import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vite-plus/test";

const source = fileURLToPath(new URL("..", import.meta.url));
const tokenStylesheet = join(source, "theme", "tokens.css");

const colourLiteral = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;

/** Hex colours and colour functions in a piece of source. */
function colourLiterals(text: string) {
  return [...text.matchAll(colourLiteral)].map((match) => match[0]);
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:[cm]?[jt]sx?|css)$/.test(entry.name) ? [path] : [];
  });
}

describe("colour literals", () => {
  test("the detector finds hex and functional colours", () => {
    expect(colourLiterals("a { color: #fff; background: #1d5bd6aa; }")).toEqual([
      "#fff",
      "#1d5bd6aa",
    ]);
    expect(
      colourLiterals("rgb(0 0 0) rgba(1,2,3,.5) hsl(1 2% 3%) oklch(50% 0.1 20) color(srgb 1 0 0)"),
    ).toHaveLength(5);
    expect(
      colourLiterals(
        "#root { color: var(--text-primary); } color-mix(in srgb, var(--a), var(--b))",
      ),
    ).toEqual([]);
  });

  test("no source file outside the token stylesheet and tests holds one", () => {
    const offenders = sourceFiles(source)
      .filter((path) => path !== tokenStylesheet && !/\.test\.[jt]sx?$/.test(path))
      .flatMap((path) =>
        colourLiterals(readFileSync(path, "utf8")).map(
          (literal) => `${relative(source, path)}: ${literal}`,
        ),
      );
    expect(offenders).toEqual([]);
  });
});
