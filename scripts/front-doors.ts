import { globSync, readFileSync } from "node:fs";
import { posix, resolve, sep } from "node:path";
import { parseSync } from "vite-plus";

const root = resolve(import.meta.dirname, "..");
const app = resolve(root, "apps/web/src");
export const listFile = resolve(root, "scripts/front-doors.txt");

const usedByEveryFolder = new Set(["ui", "test"]);

function folderOf(file: string) {
  return file.includes("/") ? file.slice(0, file.indexOf("/")) : undefined;
}

function relativePaths(file: string, source: string) {
  const parsed = parseSync(file, source);
  if (parsed.errors.length) throw new Error(`${file} must parse before its imports are checked.`);
  const paths = new Set<string>();
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    const node = value as { type?: string; value?: unknown };
    const text =
      node.type === "Literal"
        ? node.value
        : node.type === "TemplateElement"
          ? (node.value as { cooked?: unknown }).cooked
          : undefined;
    if (typeof text === "string" && /^\.\.?(\/|$)/.test(text)) paths.add(text);
    for (const child of Object.values(value)) visit(child);
  }
  visit(parsed.program);
  return paths;
}

/**
  Each place where a file of one folder names a file inside another, as `<reached> <- <file>`,
  sorted. Any relative path in the code counts, so mocks and types do too. The paths of the files
  are relative to the app's source and use `/`.
*/
export function findReaches(files: ReadonlyMap<string, string>): string[] {
  const reaches = new Set<string>();
  for (const [file, source] of files) {
    for (const path of relativePaths(file, source)) {
      const target = posix.join(posix.dirname(file), path);
      const reached = ["", ".ts", ".tsx"].map((end) => target + end).find((at) => files.has(at));
      const folder = reached && folderOf(reached);
      if (!folder || folder === folderOf(file) || usedByEveryFolder.has(folder)) continue;
      if (reached !== `${folder}/index.ts`) reaches.add(`${reached} <- ${file}`);
    }
  }
  return [...reaches].sort();
}

export function compareReaches(found: readonly string[], listed: readonly string[]) {
  return {
    unlisted: found.filter((reach) => !listed.includes(reach)),
    gone: listed.filter((reach) => !found.includes(reach)),
    kept: listed.filter((reach) => found.includes(reach)),
  };
}

export function findAppReaches() {
  const files = globSync("**/*.{ts,tsx}", { cwd: app }).map(
    (file) => [file.split(sep).join("/"), readFileSync(resolve(app, file), "utf8")] as const,
  );
  return findReaches(new Map(files));
}

export function readListedReaches() {
  return readFileSync(listFile, "utf8").split(/\r?\n/).filter(Boolean);
}
