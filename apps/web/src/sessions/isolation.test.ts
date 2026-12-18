import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const source = fileURLToPath(new URL("..", import.meta.url));

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("only the place that creates the source, and tests, import the mock source or the sample set", () => {
  const importers = sourceFiles(source)
    .filter((path) => !/\.test\.tsx?$/.test(path) && !path.includes("/test/"))
    .filter(
      (path) =>
        !/\/sessions\/(mock|mock-agent|mock-folders|sample|sample-folders|sample-timelines|sample-tools)\.ts$/.test(
          path,
        ),
    )
    .filter((path) =>
      /from\s+["'][^"']*\/(mock|mock-agent|mock-folders|sample|sample-folders|sample-timelines|sample-tools)["']/.test(
        readFileSync(path, "utf8"),
      ),
    )
    .map((path) => relative(source, path));
  expect(importers).toEqual(["machines/workspace.ts"]);
});
