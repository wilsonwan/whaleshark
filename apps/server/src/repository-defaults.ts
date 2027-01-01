import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  maxFolderCommands,
  repositoryFileSchema,
  repositoryCommandSchema,
  type RepositoryDefaults,
  type SavedCommand,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import type { StoredProject } from "./projects.ts";

const limit = 128 * 1024;
export const repositoryFile = "whaleshark.json";

export function sameDefinition(a: SavedCommand, b: SavedCommand) {
  return (
    a.name === b.name &&
    a.line === b.line &&
    !!a.setup === !!b.setup &&
    !!a.waitForSetup === !!b.waitForSetup &&
    a.page === b.page
  );
}

function problem(message: string, line?: number): RepositoryDefaults {
  return {
    commands: [],
    error: { message: repositoryFile + " — " + message, ...(line && { line }) },
  };
}

function read(folder: string) {
  const path = join(folder, repositoryFile);
  const info = lstatSync(path);
  if (!info.isFile() || realpathSync(folder) !== resolve(folder)) return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev) return;
    if (stat.size > limit) return null;
    const bytes = Buffer.allocUnsafe(limit + 1);
    let at = 0;
    while (at < bytes.length) {
      const n = readSync(fd, bytes, at, bytes.length - at, null);
      if (!n) break;
      at += n;
    }
    return at > limit
      ? null
      : new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, at));
  } finally {
    closeSync(fd);
  }
}

function decisions(db: DatabaseSync, project: string) {
  const rows = db
    .prepare(`SELECT definition, allowed FROM repository_reviews WHERE rowid IN (
    SELECT max(rowid) FROM repository_reviews WHERE project=? GROUP BY name) ORDER BY rowid`)
    .iterate(project);
  const latest = new Map<string, { command: SavedCommand; allowed: boolean }>();
  for (const row of rows) {
    const command = repositoryCommandSchema.parse(JSON.parse(String(row.definition)));
    latest.set(command.name, { command, allowed: row.allowed === 1 });
  }
  return latest;
}

function errorLine(text: string, message: string) {
  const position = /at position (\d+) \(line \d+ column \d+\)$/.exec(message)?.[1];
  if (position) return text.slice(0, Number(position)).split(/\r\n?|\n/).length;
  // Node can omit the position when it encounters an unexpected token in place of a value.
  const token =
    /"(?:[^"\\\r\n]|\\.)*"|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[,:{}[\]]|[ \t]+|\r\n?|\n/y;
  let line = 1;
  let previous = "";
  while (token.lastIndex < text.length) {
    const next = token.exec(text)?.[0];
    if (!next) break;
    if (next.startsWith("\n") || next.startsWith("\r")) {
      line++;
      continue;
    }
    if (next.startsWith(" ") || next.startsWith("\t")) continue;
    if (next === "," || next === ":" || next === "]" || next === "}") {
      if (!previous || previous === "," || previous === ":") break;
      if (previous === "[" && next !== "]") break;
      if (previous === "{" && next !== "}") break;
    }
    previous = next;
  }
  return line;
}

export function readRepository(
  db: DatabaseSync,
  project: StoredProject,
): RepositoryDefaults | undefined {
  if (project.withoutFolder) return;
  let text;
  try {
    text = read(project.path);
  } catch (error) {
    if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) return;
    return problem("Could not read a UTF-8 file in this folder.");
  }
  if (text === undefined) return problem("Expected a regular file inside the folder.");
  if (text === null) return problem("The file exceeds 128 KiB.");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return problem("Invalid JSON.", errorLine(text, error.message));
  }
  const parsed = repositoryFileSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return problem(`Invalid ${issue.path.join(".") || "root object"}. ${issue.message}`);
  }
  const { commands, ...defaults } = parsed.data;
  const latest = decisions(db, project.id);
  const personal = project.choices?.commands ?? [];
  const room = maxFolderCommands - personal.length;
  function conflict(command: SavedCommand) {
    if (personal.some((c) => c.name === command.name)) return "A personal command has this name.";
    if (command.setup && personal.some((c) => c.setup))
      return "A personal command already runs setup.";
    return undefined;
  }
  const active = new Set<string>();
  for (const { command, allowed } of latest.values()) {
    if (active.size === room) break;
    if (allowed && !conflict(command) && commands.some((c) => sameDefinition(c, command)))
      active.add(command.name);
  }
  return {
    ...defaults,
    commands: commands.map((command): RepositoryDefaults["commands"][number] => {
      if (active.has(command.name)) return { command, state: "approved" };
      const decision = latest.get(command.name);
      const previous = decision?.allowed ? decision.command : undefined;
      const reason =
        conflict(command) ??
        (active.size === room ? "The folder already has 20 commands." : undefined);
      if (reason) return { command, state: "blocked", reason, ...(previous && { previous }) };
      if (previous) return { command, state: "changed", previous };
      return { command, state: "pending" };
    }),
  };
}
