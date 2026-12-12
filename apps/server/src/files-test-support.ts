import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { errorCode, methods, type GitTarget } from "@whaleshark/protocol";
import { afterEach } from "vite-plus/test";
import { Files } from "./files-methods.ts";
import { systemFiles, type FilesSystem } from "./files-system.ts";
import { gitRunner, type RunGit } from "./git-run.ts";
import { testGitEnvironment, type GitEnvironment } from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { TestClock } from "./test-sessions.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export interface HarnessOptions {
  environment?: (base: GitEnvironment, root: string) => GitEnvironment;
  system?: (base: FilesSystem, root: string) => FilesSystem;
  wrapGit?: (run: RunGit) => RunGit;
  clock?: SessionClock | "fake";
  project?: string;
  dataDir?: string;
  folderGate?: Promise<void>;
}

export interface SearchOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  path?: string;
  id?: string;
}

export interface Harness {
  root: string;
  project: string;
  env: GitEnvironment;
  baseEnv: GitEnvironment;
  logs: string[];
  clock: SessionClock;
  fakeClock: TestClock | undefined;
  files: Files;
  gitRuns: { count: number };
  folders: Map<string, string>;
  list(path?: string, id?: string): ReturnType<typeof listResult>;
  read(
    path: string,
    extra?: { offset?: number; known?: string },
    id?: string,
  ): ReturnType<typeof readResult>;
  rawList(path?: string, id?: string): ReturnType<Files["list"]>;
  rawRead(path: string, extra?: { offset?: number; known?: string }): ReturnType<Files["read"]>;
  search(
    query: string,
    extra?: SearchOptions,
    signal?: AbortSignal,
  ): ReturnType<typeof searchResult>;
  rawSearch(
    query: string,
    extra?: SearchOptions,
    signal?: AbortSignal,
  ): ReturnType<Files["search"]>;
  find(query: string, id?: string): ReturnType<typeof findResult>;
  rawFind(query: string, id?: string): ReturnType<Files["find"]>;
  deny(path: string): void;
  write(path: string, content?: string | Uint8Array): void;
  mkdir(path: string): string;
  dispose(): void;
}

async function listResult(promise: ReturnType<Files["list"]>) {
  return methods["files.list"].result.parse(await promise);
}

async function readResult(promise: ReturnType<Files["read"]>) {
  return methods["files.read"].result.parse(await promise);
}

async function searchResult(promise: ReturnType<Files["search"]>) {
  return methods["files.search"].result.parse(await promise);
}

async function findResult(promise: ReturnType<Files["find"]>) {
  return methods["files.find"].result.parse(await promise);
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ws-files-")));
  const base = testGitEnvironment(root);
  const env = options.environment?.(base, root) ?? base;
  const project = join(root, options.project ?? "project");
  mkdirSync(project, { recursive: true });
  const fakeClock = options.clock === "fake" ? new TestClock() : undefined;
  const clock = fakeClock ?? (options.clock as SessionClock | undefined) ?? systemSessionClock;
  const folders = new Map<string, string>([["p", project]]);
  const gitRuns = { count: 0 };
  const run = gitRunner({ environment: () => Promise.resolve(env), clock });
  const runGit: RunGit = (command) => {
    gitRuns.count++;
    return (options.wrapGit?.(run) ?? run)(command);
  };
  const logs: string[] = [];
  const files = new Files({
    dataDir: join(root, options.dataDir ?? "data"),
    folder: async (target: GitTarget) => {
      await options.folderGate;
      const found = folders.get(target.project ?? target.session ?? "");
      if (found === undefined) {
        throw new MethodError(errorCode.notFound, "No project has this id.");
      }
      return { path: found, worktree: false };
    },
    runGit,
    clock,
    log: (line) => logs.push(line),
    ...(options.system === undefined ? {} : { system: options.system(systemFiles, root) }),
  });
  const denied: string[] = [];
  const rawList = (path?: string, id = "p") =>
    files.list(
      methods["files.list"].params.parse({
        target: { project: id },
        ...(path === undefined ? {} : { path }),
      }),
    );
  const rawRead = (path: string, extra: { offset?: number; known?: string } = {}, id = "p") =>
    files.read(methods["files.read"].params.parse({ target: { project: id }, path, ...extra }));
  const rawSearch = (
    query: string,
    { id = "p", ...extra }: SearchOptions = {},
    signal?: AbortSignal,
  ) =>
    files.search(
      methods["files.search"].params.parse({ target: { project: id }, query, ...extra }),
      signal ?? new AbortController().signal,
    );
  const rawFind = (query: string, id = "p") =>
    files.find(methods["files.find"].params.parse({ target: { project: id }, query }));
  return {
    root,
    project,
    env,
    baseEnv: base,
    logs,
    clock,
    fakeClock,
    files,
    gitRuns,
    folders,
    list: (path, id) => listResult(rawList(path, id)),
    read: (path, extra, id) => readResult(rawRead(path, extra, id)),
    rawList,
    rawRead,
    search: (query, extra, signal) => searchResult(rawSearch(query, extra, signal)),
    rawSearch,
    find: (query, id) => findResult(rawFind(query, id)),
    rawFind,
    deny(path) {
      denied.push(path);
      chmodSync(path, 0);
    },
    write(path, content = "") {
      const file = join(project, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    },
    mkdir(path) {
      const folder = join(project, path);
      mkdirSync(folder, { recursive: true });
      return folder;
    },
    dispose() {
      for (const path of denied) chmodSync(path, 0o700);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export function useHarness(): (options?: HarnessOptions) => Harness {
  const made: Harness[] = [];
  afterEach(() => {
    for (const harness of made.splice(0)) harness.dispose();
  });
  return (options) => {
    const harness = createHarness(options);
    made.push(harness);
    return harness;
  };
}

export async function failure(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

export function names(result: { entries: readonly { name: string }[] }): string[] {
  return result.entries.map((entry) => entry.name);
}

export function expectNoneOf(texts: readonly string[], secrets: readonly string[]): string[] {
  return texts.flatMap((text) =>
    secrets.filter((secret) => secret !== "" && text.includes(secret)),
  );
}

export const hasMkfifo = spawnSync("sh", ["-c", "command -v mkfifo"]).status === 0;

export function makeFifo(path: string): void {
  execFileSync("mkfifo", [path]);
}

export function releasePipe(path: string): void {
  try {
    closeSync(openSync(path, constants.O_WRONLY | constants.O_NONBLOCK));
  } catch {
    // ENXIO: no one is waiting to read.
  }
}
