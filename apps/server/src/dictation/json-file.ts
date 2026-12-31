import { fileMode, tightenFile, writePrivateText } from "../private-files.ts";
import { readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { isSystemError, osReason } from "../exit.ts";
import { makePrivateFolder } from "./private-folder.ts";

export const maxJsonFileBytes = 1024 * 1024;

/**
 * Reads a JSON file. Returns `undefined` when the file does not exist. Throws an Error with a
 * message for people when the file cannot be read, is larger than `maxJsonFileBytes`, or is not
 * valid JSON.
 */
export function readJsonFile(path: string): unknown {
  let text: string;
  try {
    fileMode(path);
    const size = statSync(path).size;
    if (size > maxJsonFileBytes) throw new Error(`it is larger than ${maxJsonFileBytes} bytes`);
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    throw new Error(`Cannot read ${path}: ${osReason(error)}`, { cause: error });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${osReason(error)}`, { cause: error });
  }
}

/**
 * Writes the value as JSON with mode 0600, to a new file beside the old one and then renamed over
 * it, so that a reader sees the old file or the new one whole. It is synchronous, so writes land
 * in the order they are called. The folder is made with mode 0700 when it is missing. Throws when
 * the write fails, leaving the old file as it was.
 */
export function writeJsonFile(path: string, value: unknown): void {
  makePrivateFolder(dirname(path));
  fileMode(path);
  const next = `${path}.new`;
  fileMode(next);
  try {
    writePrivateText(next, JSON.stringify(value));
    tightenFile(next);
    renameSync(next, path);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}
