import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gatherMs } from "./record/record.ts";
import { recordFolderName } from "./record/files.ts";

const checkout = fileURLToPath(new URL("../../../", import.meta.url));

/** Where the whole records of failed checks are kept. CI keeps this folder with the run. */
const keptFolder = () =>
  process.env.WHALESHARK_FAILED_RECORDS ?? join(checkout, "dist/failed-records");

const keptMs = 7 * 24 * 60 * 60_000;
const mostServers = 4;
const mostNameLength = 60;

type RecordFile = { name: string; bytes: Buffer };

interface Check {
  name: string;
  /** When it began, in milliseconds since 1970. */
  from: number;
}

interface NotedServer {
  dataDir: string;
  /** What its record held when it exited. */
  left?: { files: RecordFile[]; at: number };
}

const noted = new Set<NotedServer>();

function recordFiles(dataDir: string): RecordFile[] {
  const folder = join(dataDir, recordFolderName);
  try {
    return readdirSync(folder).map((name) => ({ name, bytes: readFileSync(join(folder, name)) }));
  } catch {
    return [];
  }
}

/** Remembers a server that a check starts, and what its record holds when it exits. */
export function noteServer(child: ChildProcess, dataDir: string): void {
  const ended = [...noted].filter(({ left }) => left);
  for (const server of ended.slice(0, -mostServers)) noted.delete(server);
  const server: NotedServer = { dataDir };
  noted.add(server);
  child.once("exit", () => {
    server.left = { files: recordFiles(dataDir), at: Date.now() };
  });
}

const plainName = (name: string) =>
  name
    .replaceAll(/[^\w.-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, mostNameLength);

function removeOld(folder: string) {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if ((statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < Date.now() - keptMs)
      rmSync(path, { recursive: true, force: true });
  }
}

function keep(files: readonly RecordFile[], name: string): string {
  const folder = keptFolder();
  mkdirSync(folder, { recursive: true });
  removeOld(folder);
  const dataDir = mkdtempSync(join(folder, `${plainName(name)}-`));
  const record = join(dataDir, recordFolderName);
  mkdirSync(record, { mode: 0o700 });
  for (const { name, bytes } of files) writeFileSync(join(record, name), bytes, { mode: 0o600 });
  return dataDir;
}

/** Keeps the record that a check's server left, and explains it in a few lines. */
export const explainRecord = (dataDir: string, check: Check): Promise<string | undefined> =>
  explain(recordFiles(dataDir), check);

async function explain(files: readonly RecordFile[], { name, from }: Check) {
  if (files.length === 0) return undefined;
  const { shortRecord } = await import("./test-record-text.ts");
  const kept = keep(files, name);
  const shownPath = kept.startsWith(checkout) ? relative(checkout, kept) : kept;
  const text = shortRecord(kept, { from, to: Date.now() + 1 });
  return (
    text &&
    [
      "The server's record of it:",
      text,
      `  More: pnpm -s server record summary --data-dir ${shownPath}`,
    ].join("\n")
  );
}

/** Explains the records of the servers that ran since a failed test began. */
export async function explainServers(check: Check): Promise<string | undefined> {
  const servers = [...noted].filter(({ left }) => !left || left.at >= check.from);
  if (servers.some(({ left, dataDir }) => !left && existsSync(dataDir)))
    await new Promise((resolve) => setTimeout(resolve, gatherMs * 1.2));
  const texts: (string | undefined)[] = [];
  for (const { left, dataDir } of servers.slice(-mostServers))
    texts.push(await explain(left?.files ?? recordFiles(dataDir), check));
  return texts.filter(Boolean).join("\n\n") || undefined;
}
