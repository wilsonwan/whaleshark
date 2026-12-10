import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const app = fileURLToPath(new URL("../..", import.meta.url));
const source = join(app, "src");
const gallery = join(source, "gallery");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [path] : [];
  });
}

test("no app code outside the gallery imports the gallery, so the build leaves it out", () => {
  const offenders = sourceFiles(source)
    .filter((path) => !path.startsWith(gallery + "/"))
    .filter((path) => /from\s+["'][^"']*\/gallery\//.test(readFileSync(path, "utf8")))
    .map((path) => relative(app, path));
  expect(offenders).toEqual([]);
});

test("the built page starts the app, and the gallery has its own development page", () => {
  expect(readFileSync(join(app, "index.html"), "utf8")).toContain('src="/src/main.tsx"');
  expect(readFileSync(join(app, "gallery.html"), "utf8")).toContain('src="/src/gallery/main.tsx"');
  // The build takes only index.html. A second page would need its own build input.
  expect(readFileSync(join(app, "vite.config.ts"), "utf8")).not.toMatch(/gallery|input\s*:/);
});
