import type { MockFile, MockRepositoryInit } from "./mock-repository";
import { sampleLink } from "./mock-pull-requests";
import { sampleHead } from "./mock-repository";

const numbered = (prefix: string, count: number, change?: Record<number, string>) =>
  Array.from(
    { length: count },
    (_, index) => `${change?.[index + 1] ?? `${prefix} ${index + 1}`}\n`,
  ).join("");

const appBase = numbered("app line", 12);
const appStaged = numbered("app line", 12, { 4: "app line four, staged" });
const appChanged = numbered("app line", 12, {
  4: "app line four, staged",
  10: "app line ten, changed",
});

const guideBase = "# Guide\n\nStart a session.\nStop a session.\n";
const guideStaged = "# Guide\n\nStart a session.\nStop a session.\nOpen the Git view.\n";

const packageBase = '{\n  "name": "whaleshark",\n  "private": true\n}\n';
const packageChanged = '{\n  "name": "whaleshark",\n  "private": true,\n  "type": "module"\n}\n';

const legacy = "export const legacy = true;\n";
const theme = ":root {\n  color-scheme: light dark;\n}\n";
const renamed = "export function sessionName(id: string) {\n  return id;\n}\n";
const added = 'export const status = "ready";\nexport const branch = "main";\n';
const script = "#!/usr/bin/env node\nconsole.log(process.argv);\n";

const conflictBase = numbered("config line", 8);
const conflictMarked =
  "config line 1\nconfig line 2\n<<<<<<< HEAD\nconfig line three, ours\n=======\nconfig line three, theirs\n>>>>>>> feature\nconfig line 4\n";

const sharedFiles = (): MockFile[] => [
  { path: "src/app.ts", head: appBase, index: appStaged, worktree: appChanged },
  { path: "docs/guide.md", head: guideBase, index: guideStaged, worktree: guideStaged },
  { path: "src/status.ts", index: added, worktree: added },
  { path: "src/legacy.ts", head: legacy },
  { path: "src/old-name.ts", head: renamed },
  { path: "src/session-name.ts", index: renamed, worktree: renamed },
  {
    path: "assets/banner.png",
    head: { hidden: "binary", revision: "1" },
    index: { hidden: "binary", revision: "2" },
    worktree: { hidden: "binary", revision: "2" },
  },
  { path: "package.json", head: packageBase, index: packageBase, worktree: packageChanged },
  { path: "src/theme.css", head: theme, index: theme },
  {
    path: "assets/logo.png",
    head: { hidden: "binary", revision: "1" },
    index: { hidden: "binary", revision: "1" },
    worktree: { hidden: "binary", revision: "2" },
  },
  {
    path: "data/export.json",
    head: { hidden: "too-large", added: 0, removed: 0, revision: "1" },
    index: { hidden: "too-large", added: 0, removed: 0, revision: "1" },
    worktree: { hidden: "too-large", added: 12000, removed: 3000, revision: "2" },
  },
  {
    path: "data/notes.txt",
    head: { hidden: "not-utf8", added: 0, removed: 0, revision: "1" },
    index: { hidden: "not-utf8", added: 0, removed: 0, revision: "1" },
    worktree: { hidden: "not-utf8", added: 1, removed: 1, revision: "2" },
  },
  { path: "scripts/new-script.ts", worktree: script },
  {
    path: "data/dump.sql",
    worktree: { hidden: "too-large", added: null, removed: null },
  },
  { path: "assets/icon.png", worktree: { hidden: "binary" } },
];

const conflictedFiles = (): MockFile[] => [
  {
    path: "src/config.ts",
    head: conflictBase,
    worktree: conflictMarked,
    conflict: "both-modified",
  },
  { path: "docs/api.md", head: "# API\n", conflict: "deleted-by-them" },
];

function pullRequest(index: number) {
  if (index === 3)
    return {
      ...sampleLink(104, sampleHead),
      state: "merged" as const,
      title: "Run the migration scripts",
    };
  if (index !== 0 && index !== 2) return null;
  const link = sampleLink(index === 0 ? 100 : 101, sampleHead);
  const failing = index === 2;
  link.title = failing ? "Sign release builds" : "Reconnect the tunnel";
  link.checks = {
    summary: failing ? "failed" : "pending",
    counts: { passed: 1, failed: failing ? 1 : 0, pending: failing ? 0 : 1, skipped: 0 },
    items: [
      { name: "Build", state: "passed", url: null },
      { name: "Tests", state: failing ? "failed" : "pending", url: link.url + "/checks" },
    ],
    truncated: false,
  };
  return link;
}

export function sampleGitRepositories(
  sessionIds: readonly string[],
): Record<string, MockRepositoryInit> {
  return Object.fromEntries(
    sessionIds.map((id, index) => [
      id,
      {
        head: sampleHead,
        suggestedBase: "develop",
        pullRequest: pullRequest(index),
        ...(index === 4 ? { destination: null } : {}),
        upstream: { name: "origin/main", ahead: 1, behind: 0 },
        operation: index === 0 ? "merge" : null,
        files: [...(index === 0 ? conflictedFiles() : []), ...sharedFiles()],
      } satisfies MockRepositoryInit,
    ]),
  );
}
