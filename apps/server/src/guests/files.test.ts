import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  mkdirSync,
  cpSync,
} from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { buildProgram, placeProgram, programFiles, readProgram } from "./files.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-guest-files-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the program is its own files and Node, with nothing of the server in it", () => {
  const files = readProgram();
  expect([...files.keys()].sort()).toEqual(Object.keys(programFiles).sort());
  for (const [name, text] of files) {
    if (!name.endsWith(".mjs")) continue;
    expect(stripTypeScriptTypes(text)).toBe(text);
    const imported = [...text.matchAll(/from "([^"]+)"|import\(/g)].map(([, from]) => from ?? "(");
    for (const from of imported)
      expect(from.startsWith("node:") || files.has(from.slice(2))).toBe(true);
    if (["page.mjs", "markdown.mjs"].includes(name))
      expect(text).not.toMatch(
        /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\(|new Function|createContextualFragment/,
      );
  }
});

test("a program that imports a part of the server is not built", () => {
  cpSync(import.meta.dirname, root, { recursive: true });
  const path = join(root, "program", "socket.ts");
  writeFileSync(path, `import { quote } from "../../log.ts";\n${readFileSync(path, "utf8")}`);
  expect(() => buildProgram(root)).toThrow("socket.mjs of the guest program imports ../../log.ts");
});

test("a bundle runs the files that were built into it", () => {
  mkdirSync(join(root, "guest"));
  for (const name of Object.keys(programFiles)) writeFileSync(join(root, "guest", name), name);
  const files = readProgram(pathToFileURL(join(root, "lib", "main.js")).href);
  expect([...files].every(([name, text]) => name === text)).toBe(true);
});

test("it runs from a folder that only this user reads and that nobody writes to", () => {
  const { path, program, empty } = placeProgram(new Map([["main.mjs", "a"]]));
  try {
    expect(statSync(path).mode & 0o777).toBe(0o700);
    expect(statSync(empty).mode & 0o222).toBe(0);
    expect(statSync(join(program, "main.mjs")).mode & 0o777).toBe(0o400);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});
