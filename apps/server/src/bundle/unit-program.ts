import { closeSync, constants, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { isSystemError, osReason } from "../exit.ts";
import { quote } from "../log.ts";
import { readManifest } from "./manifest.ts";

/** A unit is a few hundred bytes. A larger file is not one that this server wrote. */
export const maxUnitBytes = 64 * 1024;

const maxShownExecutable = 200;
const checkoutEntrySuffix = "/apps/server/src/main.ts";

/**
 * What the unit in the file `unitFile` runs, for the `Program:` line of `status`: `none` when
 * there is no unit, `bundle <version> at <program folder>` when it runs the Node of the program
 * folder's `current`, `checkout at <folder>` when it runs a checkout's `main.ts`, and
 * `other: <executable>` for anything else. Reads at most `maxUnitBytes`.
 */
export function describeProgram(unitFile: string, programFolder: string): string {
  let text: string;
  try {
    text = readUnit(unitFile);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return "none";
    if (error instanceof UnitTooLarge) {
      return `unknown, the unit is larger than ${maxUnitBytes} bytes`;
    }
    return `unknown, the unit cannot be read: ${quote(osReason(error), maxShownExecutable)}`;
  }
  const execStart = execStartOf(text);
  if (execStart === undefined) return "unknown, the unit has no ExecStart";
  const { executable, args } = parseExecStart(execStart);
  const current = join(programFolder, "current");
  if (executable === join(current, "node")) {
    try {
      return `bundle ${readManifest(current).version} at ${programFolder}`;
    } catch (error) {
      const reason = quote((error as Error).message, maxShownExecutable);
      return `bundle at ${programFolder}, whose version cannot be read: ${reason}`;
    }
  }
  const entry = args.find((argument) => !argument.startsWith("-"));
  if (entry?.endsWith(checkoutEntrySuffix)) {
    const folder = entry.slice(0, -checkoutEntrySuffix.length);
    return `checkout at ${quote(folder, maxShownExecutable)}`;
  }
  return `other: ${quote(executable, maxShownExecutable)}`;
}

class UnitTooLarge extends Error {}

function readUnit(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const buffer = Buffer.alloc(maxUnitBytes + 1);
    let length = 0;
    for (;;) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
      if (length > maxUnitBytes) throw new UnitTooLarge();
    }
    return buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

function execStartOf(text: string): string | undefined {
  for (const line of text.split("\n")) {
    if (line.startsWith("ExecStart=")) return line.slice("ExecStart=".length).trim();
  }
  return undefined;
}

/**
 * Reads the words of an `ExecStart=` value, undoing `quoteExecutable` for the first and
 * `quoteExecArgument` for the others. A word that is not quoted ends at a space.
 */
export function parseExecStart(value: string): { executable: string; args: string[] } {
  let position = 0;
  const skipSpaces = () => {
    while (value[position] === " " || value[position] === "\t") position++;
  };
  const words: string[] = [];
  skipSpaces();
  if (value[position] === '"') {
    const close = value.indexOf('"', position + 1);
    const end = close === -1 ? value.length : close;
    words.push(value.slice(position + 1, end).replaceAll("%%", "%"));
    position = end + 1;
  } else {
    const end = wordEnd(value, position);
    words.push(value.slice(position, end));
    position = end;
  }
  for (;;) {
    skipSpaces();
    if (position >= value.length) break;
    if (value[position] === '"') {
      const [word, next] = readQuoted(value, position + 1);
      words.push(word);
      position = next;
    } else {
      const end = wordEnd(value, position);
      words.push(value.slice(position, end));
      position = end;
    }
  }
  const [executable = "", ...args] = words;
  return { executable, args };
}

function wordEnd(value: string, from: number): number {
  let end = from;
  while (end < value.length && value[end] !== " " && value[end] !== "\t") end++;
  return end;
}

function readQuoted(value: string, from: number): [word: string, next: number] {
  let word = "";
  let position = from;
  while (position < value.length) {
    const char = value[position];
    if (char === '"') return [word, position + 1];
    if (char === "\\") {
      const escape = value[position + 1] ?? "";
      const hex = /^x([0-9a-fA-F]{2})/.exec(value.slice(position + 1, position + 4));
      if (hex?.[1] !== undefined) {
        word += String.fromCharCode(Number.parseInt(hex[1], 16));
        position += 4;
      } else {
        word += escape;
        position += 2;
      }
    } else if ((char === "%" || char === "$") && value[position + 1] === char) {
      word += char;
      position += 2;
    } else {
      word += char;
      position++;
    }
  }
  return [word, position];
}
