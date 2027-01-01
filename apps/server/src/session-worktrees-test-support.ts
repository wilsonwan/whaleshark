import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  methods,
  type MethodName,
  type Params,
  type Result,
  type WorktreeBase,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import type { RunGit } from "./git-run.ts";
import type { AgentAdapter } from "./adapter.ts";
import { Directory } from "./directory.ts";
import {
  commitAll,
  git,
  initRepository,
  testGitEnvironment,
  write,
  type GitEnvironment,
} from "./git-test-support.ts";
import { MoveFiles } from "./git-move-files.ts";
import { ToolCalls } from "./tools/calls.ts";
import { SessionWorktrees } from "./session-worktrees.ts";
import { TokenStore } from "./tools/tokens.ts";
import { MethodError } from "./method-error.ts";
import type { Call } from "./methods.ts";
import type { DeliverySessions } from "./schedules/delivery.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { TestClock, testAdapter } from "./test-sessions.ts";
import type { ToolCallsOptions } from "./tools/calls.ts";
import type { SessionClock } from "./timeline.ts";
import {
  markFile,
  presenceLimitMs,
  systemPresenceFiles,
  type PresenceFiles,
} from "./worktree-presence.ts";
import { endProcessesWith } from "./test-processes.ts";
import { steppedGit as gitSteps } from "./worktree-test-support.ts";

/** The temporary folders and Git environment of the running test. The bindings change at every test. */
export let root: string;
export let env: GitEnvironment;
export let repo: string;
export let dataDir: string;
export let pids: string;
const stops: (() => Promise<void>)[] = [];

export function stopScenes() {
  return Promise.all(stops.splice(0).map((stop) => stop()));
}

export function useWorktreeScene(): void {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
    env = { ...testGitEnvironment(root), GIT_CONFIG_GLOBAL: join(root, "home", ".gitconfig") };
    repo = join(root, "repo");
    dataDir = join(root, "data");
    pids = join(root, "pids");
    mkdirSync(pids);
    initRepository(env, repo);
    write(repo, ".gitignore", ".env\n");
    write(repo, "a.txt", "one\n");
    commitAll(env, repo, "first");
    write(repo, ".env", "SECRET=1\n");
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    const stopped = stopScenes();
    await endProcessesWith(root);
    await stopped;
    rmSync(root, { recursive: true, force: true });
  });
}

export interface SceneOptions {
  runGit?: RunGit;
  branchName?: AgentAdapter["branchName"];
  writer?: AgentAdapter;
  grant?: boolean;
  db?: DatabaseSync;
  environment?: GitEnvironment;
  clock?: SessionClock;
  maxSessions?: number;
  presenceFiles?: PresenceFiles;
}

export async function open(options: SceneOptions = {}) {
  const db = options.db ?? memoryDatabase();
  const directory = new Directory();
  const clock = options.clock ?? new TestClock();
  const logs: string[] = [];
  const failed: unknown[] = [];
  const agent = testAdapter("test");
  const current = { environment: options.environment ?? env };
  let toolOptions!: Omit<ToolCallsOptions, "log">;
  const recover = vi.spyOn(SessionWorktrees.prototype, "recover");
  const handlers = setupHandlers({
    runGit: options.runGit,
    onTools: (tools) => {
      toolOptions = tools;
    },
    onStop: (stop) => stops.push(stop),
    db,
    directory,
    dataDir,
    home: join(root, "home"),
    adapters: [
      {
        ...agent.adapter,
        ...(options.grant && { tools: "http" }),
        ...(options.branchName && { branchName: options.branchName }),
      },
      ...(options.writer ? [options.writer] : []),
    ],
    grant: options.grant
      ? () => ({
          tools: {
            url: "http://127.0.0.1:1/mcp",
            token: "a".repeat(43),
            preAllowed: [],
            servers: [],
          },
          revoke: () => {},
        })
      : undefined,
    log: (line) => logs.push(line),
    fail: (error) => failed.push(error),
    sessionClock: clock,
    environment: () => Promise.resolve(current.environment),
    ...(options.maxSessions === undefined ? {} : { maxSessions: options.maxSessions }),
    ...(options.presenceFiles ? { presenceFiles: options.presenceFiles } : {}),
  });
  const recovered = recover.mock.results.at(-1)!.value as Promise<void>;
  const transfers = {} as Call["transfers"];
  const call = async <M extends MethodName>(
    method: M,
    params: Params<M>,
    features?: string[],
    connection = transfers,
  ): Promise<Result<M>> => {
    const handler = handlers[method] as (params: unknown, call: Call) => Promise<Result<M>>;
    return handler(methods[method].params.parse(params), {
      features,
      transfers: connection,
    } as Call);
  };
  const delivery: DeliverySessions = {
    start: async (params) => handlers["sessions.start"](params, {} as Call),
    send: (params) => handlers["sessions.send"](params, {} as Call),
  };
  const add = async (path: string) => {
    const { project } = await call("projects.add", { path: realpathSync(path) });
    await call("projects.setTrust", { project: project.id, trust: "trusted" });
    return project.id;
  };
  const existing = db.prepare("SELECT id FROM projects WHERE path = ?").get(repo) as
    | { id: string }
    | undefined;
  const project = existing?.id ?? (await add(repo));
  const start = async (
    worktree: { base?: WorktreeBase; branch?: string; hint?: string } = {},
    other: string = project,
  ) => {
    const { session } = await call("sessions.start", {
      project: other,
      agent: "test",
      worktree: { base: { kind: "current" }, ...worktree },
    });
    return session.id;
  };
  const data = async (id: string) => {
    const [entity] = (await call("sessions.get", { sessions: [id] })).sessions;
    if (entity === undefined) throw new Error(`No session ${id}`);
    return entity.data;
  };
  const details = (id: string) => call("sessions.worktree", { session: id });
  const turnDone = async (id: string, text = "go") => {
    const before = agent.opened.flatMap((opened) => opened.turns).length;
    await call("sessions.send", { session: id, text });
    await vi.waitFor(() =>
      expect(agent.opened.flatMap((opened) => opened.turns)).toHaveLength(before + 1),
    );
    agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(async () => expect((await data(id)).state).toBe("done"));
  };
  const checkThenRemove = async (id: string, deleteUnpushedBranch?: boolean) => {
    const { fingerprint } = await call("worktrees.check", { session: id });
    return call("worktrees.remove", {
      session: id,
      fingerprint,
      ...(deleteUnpushedBranch === undefined ? {} : { deleteUnpushedBranch }),
    });
  };
  return {
    db,
    directory,
    clock,
    logs,
    failed,
    agent,
    call,
    delivery,
    toolOptions,
    recovered,
    add,
    project,
    start,
    data,
    details,
    turnDone,
    checkThenRemove,
    setEnvironment: (environment: GitEnvironment) => (current.environment = environment),
  };
}

export type Scene = Awaited<ReturnType<typeof open>>;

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

export function steppedGit(words: readonly string[]) {
  return gitSteps({ root, env, pids }, words);
}

export function head(dir: string, revision = "HEAD"): string {
  return git(env, dir, "rev-parse", revision).trim();
}

export function branches(dir = repo): string[] {
  return git(env, dir, "for-each-ref", "--format=%(refname:short)", "refs/heads/")
    .split("\n")
    .filter((line) => line !== "");
}

export function worktreeList(dir = repo): string[] {
  return git(env, dir, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

export function rows(scene: Scene, table: "sessions" | "worktrees"): Record<string, unknown>[] {
  return scene.db.prepare(`SELECT * FROM ${table}`).all();
}

export function worktreeRow(scene: Scene, session: string) {
  return scene.db
    .prepare(
      "SELECT w.state, w.session_id, w.removed FROM worktrees w JOIN sessions s ON s.worktree_id = w.id WHERE s.id = ?",
    )
    .get(session);
}

export function worktreeId(scene: Scene, session: string): string {
  const row = scene.db.prepare("SELECT worktree_id FROM sessions WHERE id = ?").get(session) as
    | { worktree_id: string }
    | undefined;
  return row?.worktree_id ?? "";
}

export function madeFolders(): string[] {
  const base = join(dataDir, "worktrees");
  if (!existsSync(base)) return [];
  return readdirSync(base).flatMap((name) => readdirSync(join(base, name)));
}

export function expectNothingLeft(scene: Scene, branchesBefore: readonly string[]): void {
  expect(rows(scene, "worktrees")).toEqual([]);
  expect(rows(scene, "sessions")).toEqual([]);
  expect(worktreeList()).toEqual([repo]);
  expect(branches()).toEqual(branchesBefore);
  expect(madeFolders()).toEqual([]);
}

export function remoteWithClone(): string {
  const remote = join(root, "remote.git");
  git(env, root, "init", "-q", "--bare", remote);
  git(env, repo, "remote", "add", "origin", remote);
  git(env, repo, "push", "-q", "-u", "origin", "main");
  return remote;
}

export function storeCreating(
  scene: Scene,
  fields: { folder: string; branch: string; commit: string },
): string {
  const id = randomUUID();
  scene.db
    .prepare(
      "INSERT INTO worktrees (id, project_id, session_id, repository, folder, session_folder, branch, base, base_commit, state, created, removed) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'creating', 1, NULL)",
    )
    .run(
      id,
      scene.project,
      realpathSync(join(repo, ".git")),
      fields.folder,
      fields.folder,
      fields.branch,
      JSON.stringify({ kind: "current" }),
      fields.commit,
    );
  return id;
}

export function makeCreating(
  scene: Scene,
  fields: { folder: string; branch: string; commit: string },
  cutOff: "before the mark" | "after the mark" = "after the mark",
): string {
  const id = storeCreating(scene, fields);
  const { folder, branch, commit } = fields;
  const reason = `Whaleshark is making the worktree ${id}`;
  git(
    env,
    repo,
    "worktree",
    "add",
    "-q",
    "--lock",
    "--reason",
    reason,
    "-b",
    branch,
    folder,
    commit,
  );
  if (cutOff === "after the mark") {
    writeFileSync(join(repo, ".git", "worktrees", basename(folder), markFile), id);
    git(env, repo, "worktree", "unlock", folder);
  }
  return id;
}

export function hook(name: string, script: string): void {
  const hooks = join(repo, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

export function heldPresence() {
  const held: (() => void)[] = [];
  const holding = { on: false };
  const files: PresenceFiles = {
    ...systemPresenceFiles,
    isFolder: async (path) => {
      if (holding.on) await new Promise<void>((settle) => held.push(settle));
      return systemPresenceFiles.isFolder(path);
    },
  };
  const clock = new TestClock();
  const checks = new Set<unknown>();
  const watched: SessionClock = {
    now: () => clock.now(),
    setTimeout: (callback, ms) => {
      const handle = clock.setTimeout(() => {
        checks.delete(handle);
        callback();
      }, ms);
      if (ms === presenceLimitMs) checks.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      checks.delete(handle);
      clock.clearTimeout(handle);
    },
  };
  return {
    files,
    clock: watched,
    checking: () => checks.size,
    hold: (on: boolean) => (holding.on = on),
    waiting: () => held.length,
    release: () => held.shift()?.(),
  };
}

export async function inProject(scene: Scene, project = scene.project) {
  return (await scene.call("sessions.start", { project, agent: "test" })).session.id;
}

export function originalFileMethod<K extends "read" | "replace">(method: K) {
  return Object.getOwnPropertyDescriptor(MoveFiles.prototype, method)!.value as MoveFiles[K];
}

export function privateRefs() {
  return git(env, repo, "for-each-ref", "refs/whaleshark/moves");
}
export function status(folder = repo) {
  return git(env, folder, "status", "--porcelain", "-uall");
}

export function toolsFor(scene: Scene, session: string) {
  const calls = new ToolCalls({ ...scene.toolOptions, log: (line) => scene.logs.push(line) });
  const tokens = new TokenStore();
  const { grant } = tokens.issue(session, scene.clock.now());
  const move = (args: object = {}, signal = new AbortController().signal) =>
    calls.call(grant, { name: "session_move_to_worktree", args, signal, load: () => {} });
  return { move, grant, tokens };
}

export function moveRow(scene: Scene) {
  return scene.db.prepare("SELECT phase, saved, cleared, index_cleared FROM worktree_moves").get();
}

export async function restartMove(scene: Scene) {
  const next = await open({ db: scene.db });
  await vi.waitFor(() => expect(next.logs.some((line) => line.includes("Recovery "))).toBe(true), {
    timeout: 20_000,
  });
  return next;
}

export function atPhase(scene: Scene, phase: string, action: () => void) {
  scene.db.function("during_move", () => {
    action();
    return null;
  });
  scene.db.exec(
    "CREATE TRIGGER during_move AFTER UPDATE OF phase ON worktree_moves WHEN NEW.phase='" +
      phase +
      "' BEGIN SELECT during_move(); END",
  );
}
