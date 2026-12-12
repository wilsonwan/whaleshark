import {
  errorCode,
  isGitPath,
  maxPathLength,
  maxSearchBytes,
  maxSearchFiles,
  maxSearchLineLength,
  maxSearchLines,
  maxSearchLinesPerFile,
  searchContextBefore,
  type FilesSearchResult,
  type ParsedParams,
  type SearchFile,
  type SearchLine,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { notAFolder, pathRefusal, type FileCall } from "./files-call.ts";
import type { OpenFolder } from "./files-system.ts";
import type { GitOutput } from "./git-run.ts";
import { MethodError } from "./method-error.ts";

/** How long a search has, from the arrival of its request. */
export const searchTimeLimitMs = 15_000;

export const searchTimedOutMessage =
  "The search took longer than 15 seconds. Search in a folder, or make the query longer.";

export const maxSearchOutputBytes = 16 * 1024 * 1024;

const maxScopeOutputBytes = 64 * 1024;
const gitFailedMessage = "Git could not search this folder.";
const slash = Buffer.of(0x2f);
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decode(bytes: Uint8Array): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

function gitFailed(): MethodError {
  return new MethodError(errorCode.gitFailed, gitFailedMessage);
}

/** `release` is called once the folder is open and checked, before Git runs. */
export async function searchFolder(
  call: FileCall,
  params: ParsedParams<"files.search">,
  signal: AbortSignal,
  release: () => void,
): Promise<FilesSearchResult> {
  const real = await call.resolve(params.path, "folder");
  let opened: OpenFolder;
  try {
    opened = await call.fs((system) => system.openFolder(real));
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOTDIR") throw notAFolder();
    throw pathRefusal(error, "folder");
  }
  try {
    const folder = await call.checkOpened(opened);
    release();
    return await grepFolder(call, opened.path.toString(), folder, params, signal);
  } finally {
    await opened.close().catch(() => {});
  }
}

async function grepFolder(
  call: FileCall,
  cwd: string,
  folder: Buffer,
  params: ParsedParams<"files.search">,
  signal: AbortSignal,
): Promise<FilesSearchResult> {
  const gitPrefix = await workTreePrefix(call, cwd, signal);
  const output = await runGit(
    call,
    cwd,
    call.excludingData(grepArguments(params, gitPrefix !== undefined), folder.toString()),
    maxSearchOutputBytes,
    "cut",
    signal,
  );
  if (output.code === 1) return { files: [], complete: true, skipped: 0 };
  if (output.code !== 0 && !output.cut) {
    if (
      params.regex === true &&
      output.code === 128 &&
      lastFatalLine(output.stderr)?.startsWith("fatal: -e option")
    ) {
      throw new MethodError(errorCode.invalidParams, "The regular expression is not valid.");
    }
    throw gitFailed();
  }
  const found = parseSearchOutput(output.stdout, {
    gitPrefix: gitPrefix ?? Buffer.alloc(0),
    folder,
    query: params.query,
    regex: params.regex === true,
    caseSensitive: params.caseSensitive === true,
  });
  return { files: found.files, complete: found.complete && !output.cut, skipped: found.skipped };
}

function lastFatalLine(stderr: string): string | undefined {
  return stderr.split("\n").findLast((line) => line.startsWith("fatal:"));
}

async function runGit(
  call: FileCall,
  cwd: string,
  args: readonly string[],
  maxStdout: number,
  overflow: "cut" | "fail",
  signal: AbortSignal,
): Promise<GitOutput> {
  try {
    return await call.git(cwd, args, maxStdout, {
      timeLimitMs: searchTimeLimitMs,
      overflow,
      signal,
    });
  } catch (error) {
    if (error instanceof MethodError && error.code === errorCode.timedOut) {
      throw new MethodError(errorCode.timedOut, searchTimedOutMessage);
    }
    throw error;
  }
}

async function workTreePrefix(
  call: FileCall,
  cwd: string,
  signal: AbortSignal,
): Promise<Buffer | undefined> {
  const output = await runGit(
    call,
    cwd,
    ["rev-parse", "--is-inside-work-tree", "--show-prefix"],
    maxScopeOutputBytes,
    "cut",
    signal,
  );
  if (output.cut) throw gitFailed();
  if (output.code !== 0) {
    if (/not a git repository|must be run in a work tree/.test(output.stderr)) return undefined;
    throw gitFailed();
  }
  const inside = Buffer.from("true\n");
  const outside = Buffer.from("false\n");
  if (output.stdout.subarray(0, outside.length).equals(outside)) return undefined;
  if (!output.stdout.subarray(0, inside.length).equals(inside)) throw gitFailed();
  return withoutFinalLineEnd(output.stdout.subarray(inside.length));
}

function withoutFinalLineEnd(output: Buffer): Buffer {
  return output.subarray(0, output.length - 1);
}

function grepArguments(params: ParsedParams<"files.search">, inWorkTree: boolean): string[] {
  return [
    "grep",
    ...(inWorkTree ? ["--untracked"] : ["--no-index", "--exclude-standard"]),
    "-z",
    "-n",
    "--column",
    "--full-name",
    "-I",
    "--no-color",
    "--threads=4",
    "--no-recurse-submodules",
    params.regex === true ? "-E" : "-F",
    ...(params.caseSensitive === true ? [] : ["-i"]),
    "-e",
    params.query,
  ];
}

export interface SearchOutputOptions {
  gitPrefix: Buffer;
  folder: Buffer;
  query: string;
  regex: boolean;
  caseSensitive: boolean;
}

type Place =
  | { kind: "left-out" }
  | { kind: "skipped" }
  | { kind: "file"; path: string; entry: SearchFile | undefined };

/**
 * Reads the output of `git grep -z -n --column`, one record of path, line number, column and
 * text for each matching line, with the records of a file together. An incomplete last record is
 * dropped.
 */
export function parseSearchOutput(output: Buffer, options: SearchOutputOptions): FilesSearchResult {
  const files: SearchFile[] = [];
  const measure = lengthMeasure(options);
  let skipped = 0;
  let lines = 0;
  let bytes = 2;
  let previous: Buffer | undefined;
  let place: Place = { kind: "left-out" };
  for (let at = 0; at < output.length;) {
    const pathEnd = output.indexOf(0, at);
    const numberEnd = pathEnd === -1 ? -1 : output.indexOf(0, pathEnd + 1);
    const columnEnd = numberEnd === -1 ? -1 : output.indexOf(0, numberEnd + 1);
    const textEnd = columnEnd === -1 ? -1 : output.indexOf(0x0a, columnEnd + 1);
    if (textEnd === -1) break;
    const rawPath = output.subarray(at, pathEnd);
    at = textEnd + 1;
    if (previous === undefined || !rawPath.equals(previous)) {
      previous = rawPath;
      place = placeOf(rawPath, options);
    }
    if (place.kind === "left-out") continue;
    if (place.kind === "skipped") {
      skipped++;
      continue;
    }
    if (place.entry !== undefined && place.entry.lines.length === maxSearchLinesPerFile) {
      place.entry.more++;
      continue;
    }
    const number = Number(output.toString("latin1", pathEnd + 1, numberEnd));
    if (!Number.isSafeInteger(number) || number < 1) continue;
    const text = output.subarray(columnEnd + 1, textEnd);
    const decoded = decode(text);
    if (decoded === undefined) {
      skipped++;
      continue;
    }
    const column = Number(output.toString("latin1", numberEnd + 1, columnEnd));
    const line = lineOf(
      number,
      decoded,
      utf16IndexOfUtf8Offset(text, zeroBasedByteOffset(text, column)),
      measure,
    );
    const lineSize = Buffer.byteLength(JSON.stringify(line));
    const starts = place.entry === undefined;
    if (starts && files.length === maxSearchFiles) return { files, skipped, complete: false };
    const size = starts
      ? sizeWithLargestMore(place.path) + lineSize + (files.length === 0 ? 0 : 1)
      : lineSize + 1;
    if (lines === maxSearchLines || bytes + size > maxSearchBytes) {
      return { files, skipped, complete: false };
    }
    bytes += size;
    lines++;
    if (place.entry === undefined) {
      place.entry = { path: place.path, lines: [], more: 0 };
      files.push(place.entry);
    }
    place.entry.lines.push(line);
  }
  return { files, skipped, complete: true };
}

function sizeWithLargestMore(path: string): number {
  return Buffer.byteLength(JSON.stringify({ path, lines: [], more: Number.MAX_SAFE_INTEGER }));
}

function placeOf(raw: Buffer, options: SearchOutputOptions): Place {
  const { gitPrefix, folder } = options;
  if (raw.length <= gitPrefix.length || !raw.subarray(0, gitPrefix.length).equals(gitPrefix)) {
    return { kind: "left-out" };
  }
  const relative = raw.subarray(gitPrefix.length);
  const path = decode(folder.length === 0 ? relative : Buffer.concat([folder, slash, relative]));
  if (path === undefined) return { kind: "skipped" };
  if (!isGitPath(path) || !withinCharacters(path, maxPathLength)) return { kind: "left-out" };
  return { kind: "file", path, entry: undefined };
}

function withinCharacters(text: string, max: number): boolean {
  if (text.length <= max) return true;
  let count = 0;
  for (const _ of text) {
    if (++count > max) return false;
  }
  return true;
}

function zeroBasedByteOffset(text: Buffer, oneBasedByteColumn: number): number {
  if (!Number.isSafeInteger(oneBasedByteColumn)) return 0;
  return Math.min(Math.max(oneBasedByteColumn - 1, 0), text.length);
}

function utf16IndexOfUtf8Offset(text: Buffer, offset: number): number {
  let units = 0;
  for (let at = 0; at < offset; at++) {
    const byte = text[at]!;
    if (byte >= 0xf0) units += 2;
    else if (byte < 0x80 || byte >= 0xc0) units++;
  }
  return units;
}

type LengthMeasure = (text: string, column: number) => number | null;

function lineOf(
  number: number,
  line: string,
  matchUnit: number,
  measure: LengthMeasure,
): SearchLine {
  const shown = windowOf(line, matchUnit);
  return {
    line: number,
    text: shown.text,
    cut: shown.cut,
    column: shown.column,
    length: measure(shown.text, shown.column),
  };
}

function characterUnits(text: string, at: number): number {
  return text.codePointAt(at)! > 0xffff ? 2 : 1;
}

function previousCharacterUnits(text: string, at: number): number {
  const low = text.charCodeAt(at - 1);
  const high = at >= 2 ? text.charCodeAt(at - 2) : 0;
  return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? 2 : 1;
}

function windowOf(
  line: string,
  matchUnit: number,
): { text: string; cut: SearchLine["cut"]; column: number } {
  if (withinCharacters(line, maxSearchLineLength)) {
    return { text: line, cut: "none", column: matchUnit };
  }
  let start = matchUnit;
  for (let back = 0; back < searchContextBefore && start > 0; back++) {
    start -= previousCharacterUnits(line, start);
  }
  let end = start;
  for (let shown = 0; shown < maxSearchLineLength && end < line.length; shown++) {
    end += characterUnits(line, end);
  }
  const cut = start === 0 ? "end" : end === line.length ? "start" : "both";
  return { text: line.slice(start, end), cut, column: matchUnit - start };
}

function fold(text: string): string {
  return Array.from(text, (character) => character.toUpperCase().toLowerCase()).join("");
}

function lengthMeasure(options: SearchOutputOptions): LengthMeasure {
  const { query } = options;
  if (options.regex) return () => null;
  if (options.caseSensitive) return (text, column) => Math.min(query.length, text.length - column);
  const folded = fold(query);
  return (text, column) => {
    let seen = "";
    let walked = 0;
    for (const character of text.slice(column)) {
      seen += fold(character);
      walked += character.length;
      if (seen.length >= folded.length) break;
    }
    return Math.min(seen === folded ? walked : query.length, text.length - column);
  };
}
