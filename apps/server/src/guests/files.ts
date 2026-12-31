import { folderMode } from "../private-files.ts";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Limits itself further than its starter can, and becomes the program. */
export const cageEntry = "cage.mjs";
export const programEntry = "main.mjs";

/** Every file of the guest program and its page, by its name in the folder it runs from. */
export const programFiles: Readonly<Record<string, string>> = {
  [cageEntry]: "program/cage.ts",
  [programEntry]: "program/main.ts",
  "wire.mjs": "program/wire.ts",
  "socket.mjs": "program/socket.ts",
  "links.mjs": "program/links.ts",
  "known.mjs": "program/known.ts",
  "hooks.mjs": "program/hooks.ts",
  "web.mjs": "program/web.ts",
  "page.mjs": "page/page.ts",
  "markdown.mjs": "page/markdown.ts",
  "page.css": "page/page.css",
  "index.html": "page/index.html",
};

function plainScript(name: string, source: string): string {
  const script = stripTypeScriptTypes(source).replace(
    /( from )"\.\/([a-z]+)\.ts";/g,
    '$1"./$2.mjs";',
  );
  const others = [...script.matchAll(/^(?:import|export) [^;]*? from "([^"]+)";/gm)]
    .map(([, from = ""]) => from)
    .filter((from) => !from.startsWith("node:") && !Object.hasOwn(programFiles, from.slice(2)));
  if (others.length) throw new Error(`${name} of the guest program imports ${others.join(", ")}`);
  return script;
}

/** The files as they run, made from the sources in `folder`. Nothing of the server is in them. */
export function buildProgram(folder: string): Map<string, string> {
  return new Map(
    Object.entries(programFiles).map(([name, path]) => {
      const source = readFileSync(join(folder, path), "utf8");
      return [name, extname(path) === ".ts" ? plainScript(name, source) : source];
    }),
  );
}

/** A bundle holds the files in the folder `guest` beside `lib`, and a checkout their sources. */
export function readProgram(moduleUrl: string = import.meta.url): Map<string, string> {
  if (extname(new URL(moduleUrl).pathname) === ".ts")
    return buildProgram(fileURLToPath(new URL(".", moduleUrl)));
  const folder = fileURLToPath(new URL("../guest/", moduleUrl));
  return new Map(
    Object.keys(programFiles).map((name) => [name, readFileSync(join(folder, name), "utf8")]),
  );
}

export interface ProgramFolder {
  path: string;
  /** Holds the files, and nothing else. */
  program: string;
  /** Holds nothing. The program works in it. */
  empty: string;
}

/** Puts the files in a new folder that only this user reads and nobody writes to. */
export function placeProgram(files: ReadonlyMap<string, string>): ProgramFolder {
  const path = mkdtempSync(join(tmpdir(), "whaleshark-guest-"));
  const program = join(path, "program");
  const empty = join(path, "empty");
  mkdirSync(program, { mode: folderMode(program) });
  mkdirSync(empty, { mode: 0o500 });
  for (const [name, text] of files) writeFileSync(join(program, name), text, { mode: 0o400 });
  return { path, program, empty };
}
