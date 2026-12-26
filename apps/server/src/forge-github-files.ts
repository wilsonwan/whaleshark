import { forgeChangedFileSchema, type ForgeChangedFile, type Result } from "@whaleshark/protocol";
import { fileDiff } from "./forge-diff.ts";
import { invalid } from "./forge-github-map.ts";

const perPage = 100;
const cap = 3000;

export function filesEndpoint(repo: string, number: number, page: number) {
  if (!Number.isInteger(page) || page < 1 || page * perPage > cap) invalid();
  return `${repo}/pulls/${number}/files?per_page=${perPage}&page=${page}`;
}

function rows(json: unknown): unknown[] {
  if (!Array.isArray(json) || json.length > perPage) invalid();
  return json;
}

function changedFile(row: unknown): ForgeChangedFile | undefined {
  if (!row || typeof row !== "object") return;
  const data = row as Record<string, unknown>;
  const status = data.status;
  const change =
    status === "removed"
      ? "deleted"
      : status === "copied"
        ? "added"
        : status === "changed"
          ? "modified"
          : status;
  const parsed = forgeChangedFileSchema.safeParse({
    path: data.filename,
    blob: forgeChangedFileSchema.shape.blob.safeParse(data.sha).data,
    ...(change === "renamed" ? { oldPath: data.previous_filename } : {}),
    change,
    additions: data.additions,
    deletions: data.deletions,
    binary: data.binary === true,
  });
  return parsed.data;
}

export function changedFiles(
  json: unknown,
  page: number,
  total: number,
): Result<"forge.changedFiles"> {
  const files = rows(json);
  const items: ForgeChangedFile[] = [];
  for (const row of files) {
    const file = changedFile(row);
    if (file) items.push(file);
  }
  return {
    items,
    unreadable: files.length - items.length,
    filesCapped: total > cap,
    next:
      files.length === perPage && page * perPage < Math.min(total, cap) ? String(page + 1) : null,
  };
}

export function findDiff(json: unknown, page: number, path: string) {
  const files = rows(json);
  for (const row of files) {
    if (!row || typeof row !== "object" || !("filename" in row) || row.filename !== path) continue;
    const file = changedFile(row) ?? invalid();
    return fileDiff(file, "patch" in row ? row.patch : undefined);
  }
  return files.length === perPage && page * perPage < cap ? "more" : null;
}
