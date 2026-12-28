import { globSync, readFileSync } from "node:fs";
import { posix, resolve, sep } from "node:path";
import { parseSync, type ParseResult } from "vite-plus";

const root = resolve(import.meta.dirname, "..");
const app = resolve(root, "apps/web/src");
export const listFile = resolve(root, "scripts/front-doors.txt");

const usedByEveryFolder = new Set(["ui", "test"]);

function folderOf(file: string) {
  return file.includes("/") ? file.slice(0, file.indexOf("/")) : undefined;
}

const relative = /^\.\.?(\/|$)/;
const quotedRelative = /["'`}](\.\.?\/(?:(?!\$\{)[^"'`\n])*)/g;
const escapedRelative =
  /["'`}](?:\.{0,2}(?:\\(?:u\{?0*2[ef]|x2[ef]|[./\r\n])|&[#a-z])|\.\.?\/[^"'`\n]*[\\&])/i;

function importedPaths({ module }: ParseResult) {
  return [
    ...module.staticImports.map(({ moduleRequest }) => moduleRequest.value),
    ...module.staticExports.flatMap(({ entries }) =>
      entries.flatMap(({ moduleRequest }) => moduleRequest?.value ?? []),
    ),
  ];
}

function literalPaths({ program }: ParseResult) {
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
    if (typeof text === "string" && relative.test(text)) paths.add(text);
    for (const child of Object.values(value)) visit(child);
  }
  visit(program);
  return paths;
}

function reachesOfFile(
  file: string,
  source: string,
  reachesBy: (paths: Iterable<string>) => Set<string>,
) {
  const isEscaped = escapedRelative.test(source);
  const possible = reachesBy(Array.from(source.matchAll(quotedRelative), ([, path]) => path!));
  if (!possible.size && !isEscaped) return possible;
  const parsed = parseSync(file, source);
  if (parsed.errors.length) throw new Error(`${file} must parse before its imports are checked.`);
  const imported = reachesBy(importedPaths(parsed));
  if (!isEscaped && [...possible].every((reach) => imported.has(reach))) return imported;
  return reachesBy(literalPaths(parsed));
}

/**
  Each place where a file of one folder names a file inside another, as `<reached> <- <file>`,
  sorted. Any relative path in the code counts, so mocks and types do too. The paths of the files
  are relative to the app's source and use `/`.
*/
export function findReaches(files: ReadonlyMap<string, string>): string[] {
  const reaches = new Set<string>();
  for (const [file, source] of files) {
    const reachesBy = (paths: Iterable<string>) => {
      const found = new Set<string>();
      for (const path of paths) {
        const target = posix.join(posix.dirname(file), path);
        const reached = ["", ".ts", ".tsx"].map((end) => target + end).find((at) => files.has(at));
        const folder = reached && folderOf(reached);
        if (!folder || folder === folderOf(file) || usedByEveryFolder.has(folder)) continue;
        if (reached !== `${folder}/index.ts`) found.add(`${reached} <- ${file}`);
      }
      return found;
    };
    for (const reach of reachesOfFile(file, source, reachesBy)) reaches.add(reach);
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
