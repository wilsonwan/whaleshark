import { isAbsolute, relative, sep } from "node:path";
import {
  errorCode,
  isGitPath,
  maxFindQueryLength,
  maxSearchQueryLength,
  type GitDiffResult,
  type GitStatusEntry,
} from "@whaleshark/protocol";
import { outsideFolder } from "../files-call.ts";
import type { Files } from "../files-methods.ts";
import type { GitReader } from "../git.ts";
import { MethodError } from "../method-error.ts";
import { isPrivateKey } from "../secret-files.ts";
import { isKeyFile } from "./key-files.ts";

/** In UTF-8 bytes. An answer stays under it with its closing note. */
export const maxReadingBytes = 28 * 1024;
export const maxReadLineLength = 2000;
const maxPagesRead = 16;
const maxSearchedFiles = 60;

const keyFile =
  "This file looks like it holds a key or a password, so a side chat does not read it.";

export interface ReadingOptions {
  files: Files;
  git: GitReader;
}

class Lines {
  #lines: string[] = [];
  #bytes = 0;

  /** False, and nothing added, when the line does not fit any more. */
  add(line: string): boolean {
    const bytes = Buffer.byteLength(line) + 1;
    if (this.#bytes + bytes > maxReadingBytes) return false;
    this.#lines.push(line);
    this.#bytes += bytes;
    return true;
  }

  get empty(): boolean {
    return this.#lines.length === 0;
  }

  text(note?: string): string {
    return [...this.#lines, ...(note ? [note] : [])].join("\n");
  }
}

function shortened(line: string): string {
  return line.length > maxReadLineLength ? line.slice(0, maxReadLineLength) + " [line cut]" : line;
}

function pathOf(path: string): string | undefined {
  if (isAbsolute(path))
    throw new MethodError(errorCode.invalidParams, "Give the path from the session's folder on.");
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0) return undefined;
  const joined = parts.join("/");
  if (!isGitPath(joined)) throw outsideFolder();
  return joined;
}

function changeOf(entry: GitStatusEntry): string {
  if (entry.kind !== "changed") return entry.kind;
  const words = [
    entry.staged && `${entry.staged}, staged`,
    entry.unstaged && `${entry.unstaged}, not staged`,
  ];
  return words.filter(Boolean).join("; ");
}

/** What a side chat may look at: the text and the changes of one session's folder, without its keys. */
export class Reading {
  #options: ReadingOptions;

  constructor(options: ReadingOptions) {
    this.#options = options;
  }

  async read(session: string, asked: string, from: number): Promise<string> {
    const path = pathOf(asked);
    if (path === undefined) throw new MethodError(errorCode.notAFile, "This is a folder.");
    const lines = new Lines();
    let line = 1;
    let offset: number | null = 0;
    let rest = "";
    for (let page = 0; page < maxPagesRead && offset !== null; page++) {
      const result = await this.#page(session, path, offset);
      offset = result.next;
      const parts = (rest + result.text).split("\n");
      rest = offset === null ? "" : parts.pop()!;
      if (offset === null && parts.at(-1) === "") parts.pop();
      for (const text of parts) {
        if (line >= from && !lines.add(shortened(text.replace(/\r$/, ""))))
          return lines.text(`[The file goes on. Read on from line ${line}.]`);
        line++;
      }
    }
    if (offset !== null) return lines.text("[The file is too large to read further.]");
    if (!lines.empty) return lines.text();
    return line === 1 ? "[The file is empty.]" : `[The file has ${line - 1} lines.]`;
  }

  async search(session: string, query: string, regex: boolean, asked: string, signal: AbortSignal) {
    const folder = pathOf(asked);
    if (/[\0\r\n]/.test(query))
      throw new MethodError(errorCode.invalidParams, "Search for a text of one line.");
    const found = await this.#options.files.search(
      { target: { session }, query, regex, ...(folder && { path: folder }) },
      signal,
    );
    const lines = new Lines();
    const open = found.files.filter(({ path }) => !isKeyFile(path));
    let complete = found.complete && open.length <= maxSearchedFiles;
    for (const file of open.slice(0, maxSearchedFiles)) {
      if (await this.#isKey(session, file.path)) continue;
      const fits = file.lines.every((hit) => lines.add(`${file.path}:${hit.line}: ${hit.text}`));
      if (file.more > 0) complete = false;
      if (fits) continue;
      complete = false;
      break;
    }
    if (lines.empty) return "Nothing matches.";
    return lines.text(
      complete ? undefined : "[There are more matches. Search for something narrower.]",
    );
  }

  async find(session: string, query: string): Promise<string> {
    const { paths } = await this.#options.files.find({ target: { session }, query });
    const lines = new Lines();
    for (const path of paths) if (!lines.add(path)) break;
    return lines.empty ? "No file matches." : lines.text();
  }

  async list(session: string, asked: string): Promise<string> {
    const path = pathOf(asked);
    const result = await this.#options.files.list({ target: { session }, ...(path && { path }) });
    const lines = new Lines();
    for (const entry of result.entries) {
      const mark = entry.kind === "folder" ? "/" : entry.kind === "link" ? " (link)" : "";
      if (!lines.add(entry.name + mark)) return lines.text("[There are more entries.]");
    }
    if (lines.empty) return "The folder is empty.";
    return lines.text(result.truncated ? "[There are more entries.]" : undefined);
  }

  async changes(session: string, asked: string): Promise<string> {
    const path = pathOf(asked);
    const { git } = this.#options;
    const target = { session };
    const { folder, repository } = await git.status({ target });
    if (repository === null) return "The folder is not in a Git repository.";
    const inside = relative(repository.root, folder).split(sep).join("/");
    const prefix = inside === "" ? "" : inside + "/";
    if (path !== undefined) return this.#diff(session, prefix, path);
    const lines = new Lines();
    lines.add(repository.branch ? `Branch: ${repository.branch}` : "No branch is checked out.");
    const own = <T extends { path: string }>(entries: readonly T[]) =>
      entries
        .filter((entry) => entry.path.startsWith(prefix))
        .map((entry) => ({ entry, name: entry.path.slice(prefix.length) }));
    const open = own(repository.entries);
    lines.add(open.length === 0 ? "No uncommitted changes." : "Uncommitted changes:");
    for (const { entry, name } of open)
      if (!lines.add(`${name}: ${changeOf(entry)}`)) return lines.text("[There are more.]");
    if (repository.truncated) lines.add("[There are more uncommitted changes.]");
    const base = await git.baseFiles({ target });
    if (base.base === null) return lines.text();
    const since = own(base.files);
    if (since.length > 0) lines.add(`All changes since the branch left ${base.base}:`);
    for (const { entry, name } of since)
      if (!lines.add(`${name}: ${entry.change}`)) return lines.text("[There are more.]");
    return lines.text(base.more ? "[There are more.]" : undefined);
  }

  async #diff(session: string, prefix: string, path: string): Promise<string> {
    if (isKeyFile(path) || (await this.#isKey(session, path)))
      throw new MethodError(errorCode.permissionDenied, keyFile);
    const lines = new Lines();
    for (const [side, title] of [
      ["staged", "Staged:"],
      ["unstaged", "Not staged:"],
      ["base", "Since the branch left the default branch:"],
    ] as const) {
      if (side === "base" && !lines.empty) break;
      let diff: GitDiffResult;
      try {
        diff = await this.#options.git.diff({ target: { session }, path: prefix + path, side });
      } catch (error) {
        if (error instanceof MethodError) continue;
        throw error;
      }
      if (diff.shown !== true) {
        lines.add(`${title} its lines cannot be shown (${diff.shown}).`);
        continue;
      }
      const hunks = diff.diff.hunks ?? [];
      if (hunks.length === 0) continue;
      if (hunks.some((hunk) => hunk.lines.some((line) => isPrivateKey(line.text))))
        throw new MethodError(errorCode.permissionDenied, keyFile);
      lines.add(title);
      for (const hunk of hunks) {
        const all = [
          `@@ -${hunk.oldStart} +${hunk.newStart} @@`,
          ...hunk.lines.map((line) => marks[line.kind] + shortened(line.text)),
        ];
        if (!all.every((line) => lines.add(line))) return lines.text("[The changes go on.]");
      }
    }
    return lines.empty ? "This file has no changes." : lines.text();
  }

  async #page(session: string, path: string, offset: number) {
    const { content, next } = await this.#options.files.read(
      { target: { session }, path, offset },
      undefined,
      (real) => {
        if (isKeyFile(path) || isKeyFile(real))
          throw new MethodError(errorCode.permissionDenied, keyFile);
      },
    );
    if (content.kind !== "text")
      throw new MethodError(errorCode.notAFile, "This file is not text, so it cannot be read.");
    if (offset === 0 && isPrivateKey(content.text))
      throw new MethodError(errorCode.permissionDenied, keyFile);
    return { text: content.text, next };
  }

  async #isKey(session: string, path: string): Promise<boolean> {
    try {
      await this.#page(session, path, 0);
      return false;
    } catch (error) {
      return error instanceof MethodError && error.message === keyFile;
    }
  }
}

const marks = { added: "+", removed: "-", context: " " } as const;

export const maxQueryLengths = { search: maxSearchQueryLength, find: maxFindQueryLength } as const;
