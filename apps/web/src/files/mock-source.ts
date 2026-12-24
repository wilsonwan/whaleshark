import {
  maxFilePageBytes,
  maxFindPaths,
  maxFilesListed,
  maxFilesEntriesRead,
  maxFilesListedBytes,
  maxSearchBytes,
  maxSearchFiles,
  maxSearchLines,
  maxSearchLinesPerFile,
  maxSearchLineLength,
  searchContextBefore,
  type FileLink,
  type SearchFile,
} from "@whaleshark/protocol";
import { sampleGitRepositories } from "../git/sample-repositories";
import { sampleMatches } from "../sessions/mock-inputs";
import { failed, ok, type Failure } from "../sessions";
import { validPath, validQuery, type FileEntry, type FilesSource, type SearchLine } from "./source";

type Sample =
  | { text: string }
  | { hidden: "binary" | "not-utf8"; size: number }
  | { link: FileLink }
  | { kind: "folder" | "other" }
  | { failure: Failure };
export type SampleFolder = Record<string, Sample & { ignored?: boolean }>;

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;
const encoded = (value: unknown) => bytes(JSON.stringify(value));
const missing = () => failed<never>("No such file or folder.", "not_found");

export function sampleFolder(): SampleFolder {
  const files: SampleFolder = {
    "src/lib/net/connect.ts": { text: "export const connect = () => true;\n" },
    "packages/ssh/src/tunnel.ts": { text: "export const tunnel = connect();\n" },
    "packages/ssh/src/ports.ts": { text: "export const ports = [22];\n" },
    "temp.log": { text: "Build complete", ignored: true },
    guide: { link: { to: "file", target: "docs/guide.md" } },
    source: { link: { to: "folder", target: "src" } },
    home: { link: { to: "outside", target: null } },
    missing: { link: { to: "broken", target: null } },
    socket: { kind: "other" },
  };
  for (const path of sampleMatches(""))
    files[path] = {
      text: path.endsWith(".md")
        ? "# Whaleshark\n\nStart a session.\n"
        : path.endsWith(".txt")
          ? "Remember to retry.\n"
          : "export const retry = true;\n",
    };
  for (const { path, worktree } of sampleGitRepositories(["sample"]).sample.files!) {
    if (typeof worktree === "string") files[path] = { text: worktree };
    else if (worktree?.hidden === "too-large")
      files[path] = { text: "Sample export\n".repeat(90000) };
    else if (worktree) files[path] = { hidden: worktree.hidden, size: 3456 };
  }
  for (let i = 0; i < 6000; i++) files[`generated/${i}.txt`] = { text: String(i) };
  return files;
}

export function sampleFilePaths(files: SampleFolder) {
  return Object.keys(files).filter((path) => {
    const file = files[path];
    return (
      !file.ignored &&
      ("text" in file || "hidden" in file || ("link" in file && file.link.to === "file"))
    );
  });
}

function entryOf(name: string, file: Sample, ignored: boolean): FileEntry {
  const base = { name, ...(ignored ? { ignored: true as const } : {}) };
  if ("kind" in file) return { ...base, kind: file.kind };
  if ("link" in file) return { ...base, kind: "link", link: file.link };
  return {
    ...base,
    kind: "file",
    size: "text" in file ? bytes(file.text) : "size" in file ? file.size : 0,
  };
}

function context(line: number, full: string, index: number, length: number | null): SearchLine {
  const chars = Array.from(full);
  const start =
    chars.length <= maxSearchLineLength
      ? 0
      : Math.max(0, Array.from(full.slice(0, index)).length - searchContextBefore);
  const end = start + maxSearchLineLength;
  const text = chars.slice(start, end).join("");
  const column = index - chars.slice(0, start).join("").length;
  return {
    line,
    text,
    column,
    length: length === null ? null : Math.min(length, text.length - column),
    cut: start ? (end < chars.length ? "both" : "start") : end < chars.length ? "end" : "none",
  };
}

export function createMockFilesSource(files: SampleFolder = sampleFolder()): FilesSource {
  const versions = new Map<string, { text: string; version: string }>();
  let serial = 0;
  const lookup = (path: string) => (Object.hasOwn(files, path) ? files[path] : undefined);
  return {
    async list(_session, path = "") {
      if (path && !validPath(path)) return missing();
      const parent = lookup(path);
      if (parent && "failure" in parent) return { ok: false, failure: parent.failure };
      const prefix = path ? path + "/" : "";
      const children = new Map<string, FileEntry>();
      for (const [key, file] of Object.entries(files)) {
        if (!key.startsWith(prefix) || !validPath(key)) continue;
        const rest = key.slice(prefix.length);
        const name = rest.split("/")[0];
        if (!children.has(name))
          children.set(
            name,
            entryOf(
              name,
              rest === name ? file : { kind: "folder" },
              !!lookup(prefix + name)?.ignored,
            ),
          );
        if (children.size > maxFilesEntriesRead) break;
      }
      if (path && !children.size && !(parent && "kind" in parent && parent.kind === "folder"))
        return missing();
      const ordered = [...children.values()]
        .slice(0, maxFilesEntriesRead)
        .sort(
          (a, b) =>
            Number(b.kind === "folder") - Number(a.kind === "folder") ||
            a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
            (a.name < b.name ? -1 : 1),
        );
      const entries: FileEntry[] = [];
      let size = 2;
      for (const entry of ordered) {
        size += encoded(entry) + Number(entries.length > 0);
        if (entries.length === maxFilesListed || size > maxFilesListedBytes) break;
        entries.push(entry);
      }
      return ok({
        path,
        entries,
        unlisted: 0,
        ignored: "marked" as const,
        total: ordered.length,
        truncated: children.size > entries.length,
        complete: children.size <= maxFilesEntriesRead,
      });
    },
    async read(_session, path, offset, known) {
      if (!validPath(path)) return missing();
      let file = lookup(path);
      if (file && "link" in file && file.link.to === "file" && file.link.target)
        file = lookup(file.link.target);
      if (!file) return missing();
      if ("failure" in file) return { ok: false, failure: file.failure };
      if ("hidden" in file)
        return ok({
          version: file.hidden,
          size: file.size,
          start: offset,
          next: null,
          content: { kind: known === file.hidden ? ("unchanged" as const) : file.hidden },
        });
      if (!("text" in file)) return failed<never>("Not a file.", "not_a_file");
      const { text } = file;
      if (versions.get(path)?.text !== text)
        versions.set(path, { text, version: String(++serial) });
      const { version } = versions.get(path)!;
      const data = encoder.encode(text);
      const base = { version, size: data.length, start: offset };
      if (version === known)
        return ok({ ...base, next: null, content: { kind: "unchanged" as const } });
      let end = Math.min(data.length, offset + maxFilePageBytes);
      while (end < data.length && (data[end] & 192) === 128) end--;
      const page = new TextDecoder("utf8", { ignoreBOM: true }).decode(data.subarray(offset, end));
      return ok({
        ...base,
        next: end < data.length ? end : null,
        content: { kind: "text" as const, text: page },
      });
    },
    async find(_session, query) {
      const paths = sampleMatches(query, sampleFilePaths(files));
      return ok({ paths: paths.slice(0, maxFindPaths), complete: true });
    },
    async locate(_session, names) {
      const paths = sampleFilePaths(files);
      return ok(
        names.map((name) => {
          const ends = paths.filter((path) => path === name || path.endsWith("/" + name));
          return ends.includes(name) ? name : ends.length === 1 ? ends[0]! : null;
        }),
      );
    },
    async search(_session, query, { caseSensitive, regex }, path = "") {
      if (!validQuery(query) || (path && !validPath(path)))
        return failed("Invalid search.", "invalid_params");
      let pattern: RegExp;
      try {
        pattern = new RegExp(
          regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          caseSensitive ? "u" : "iu",
        );
      } catch {
        return failed("Invalid regular expression.", "invalid_params");
      }
      const found: SearchFile[] = [];
      let count = 0;
      let size = 2;
      let complete = true;
      outer: for (const key of Object.keys(files).sort()) {
        const file = files[key];
        if (
          (path && !key.startsWith(path + "/")) ||
          !("text" in file) ||
          file.ignored ||
          !validPath(key)
        )
          continue;
        const result: SearchFile = { path: key, lines: [], more: 0 };
        const lines = file.text.split("\n");
        if (lines.at(-1) === "") lines.pop();
        for (const [index, line] of lines.entries()) {
          const match = pattern.exec(line);
          if (!match) continue;
          if (result.lines.length === maxSearchLinesPerFile) {
            if (
              String(result.more + 1).length > String(result.more).length &&
              ++size > maxSearchBytes
            ) {
              complete = false;
              break outer;
            }
            result.more++;
            continue;
          }
          const hit = context(index + 1, line, match.index, regex ? null : match[0].length);
          const first = !result.lines.length;
          size += encoded(hit) + (first ? encoded(result) + Number(found.length > 0) : 1);
          if (
            count === maxSearchLines ||
            (first && found.length === maxSearchFiles) ||
            size > maxSearchBytes
          ) {
            complete = false;
            break outer;
          }
          if (first) found.push(result);
          result.lines.push(hit);
          count++;
        }
      }
      return ok({ files: found, complete, skipped: 0 });
    },
  };
}
