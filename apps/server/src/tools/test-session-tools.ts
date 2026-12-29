import { expect, onTestFinished } from "vite-plus/test";
import type { PermissionMode } from "@whaleshark/protocol";
import type { DevicePlatform } from "../devices/platform.ts";
import type { HandlerOptions } from "../methods.ts";
import type { Sessions } from "../sessions.ts";
import { memoryDatabase, setupHandlers, setupConnection } from "../test-connection.ts";
import { TestClock, testAdapter, everyMode, fullAccessOnly } from "../test-sessions.ts";
import { ToolCalls, type ToolCallsOptions } from "./calls.ts";
import { TokenStore } from "./tokens.ts";
import { tick } from "./test-secrets.ts";

export const project = "p";

export function setup(
  options: {
    mode?: PermissionMode;
    dataDir?: string;
    home?: string;
    maxQueued?: number;
    gatherMs?: number;
    isFolder?: () => Promise<boolean>;
    worktreeMark?: () => string;
    limit?: number;
    projects?: number;
    extraAgents?: number;
    reportsChildren?: boolean;
    limitStop?: boolean;
    db?: ReturnType<typeof memoryDatabase>;
    devices?: DevicePlatform;
    linkedWork?: HandlerOptions["linkedWork"];
    runGit?: HandlerOptions["runGit"];
    /** Where the project "API" is. A made-up path unless a test reads its files. */
    folder?: string;
    virtualFolders?: readonly string[];
    library?: HandlerOptions["library"];
    /** What the app of `peer` announces. */
    features?: string[];
    /** The time at which the server starts. */
    now?: number;
  } = {},
) {
  const db = options.db ?? memoryDatabase();
  // Node does not count its memory, so a file with many tests would keep every one of them.
  if (!options.db) onTestFinished(() => db.close());
  const clock = new TestClock();
  if (options.now !== undefined) clock.time = options.now;
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const agent = testAdapter("test", everyMode, {
    subagents: options.reportsChildren ?? false,
    limitStop: options.limitStop ?? false,
  });
  const limited = testAdapter(
    "limited",
    everyMode.filter(({ mode }) => mode !== "accept-edits"),
  );
  const high = testAdapter("high", fullAccessOnly, { models: false });
  const missing = testAdapter("missing");
  missing.adapter.check = async () => ({ state: "missing", version: null, message: "Install it" });
  const virtualFolders = ["/srv/api", "/srv/other", ...(options.virtualFolders ?? [])];
  if (!options.db) {
    const add = db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)");
    add.run(project, "API", options.folder ?? "/srv/api", "trusted");
    add.run("other", "Another", "/srv/other", "ask");
    for (let index = 0; index < (options.projects ?? 0); index++) {
      const path = "/" + "🐋".repeat(201) + index;
      add.run(String(index), "🐋".repeat(100), path, "trusted");
      virtualFolders.push(path);
    }
  }
  let optionsForTools!: Omit<ToolCallsOptions, "log">;
  const failed: unknown[] = [];
  const stops: (() => Promise<void>)[] = [];
  const handlers = setupHandlers({
    virtualFolders,
    db,
    onStop: (close) => stops.push(close),
    sessionClock: clock,
    dataDir: options.dataDir,
    home: options.home,
    devices: options.devices,
    ...(options.linkedWork && { linkedWork: options.linkedWork }),
    ...(options.runGit && { runGit: options.runGit }),
    ...(options.library && { library: options.library }),
    maxQueued: options.maxQueued,
    gatherMs: options.gatherMs,
    log,
    adapters: [
      agent.adapter,
      limited.adapter,
      high.adapter,
      missing.adapter,
      ...Array.from({ length: options.extraAgents ?? 0 }, (_, i) => ({
        ...testAdapter("agent" + i).adapter,
        name: "🐋".repeat(1024),
      })),
    ],
    environment: async () => ({ PATH: "/usr/bin" }),
    presenceFiles: {
      isFolder: options.isFolder ?? (async () => true),
      realPath: async (path) => path,
      readStart: async (path) =>
        Buffer.from(
          path.endsWith("/.git")
            ? "gitdir: /repo/worktrees/tree"
            : path.endsWith("/gitdir")
              ? "/tree/.git"
              : (options.worktreeMark?.() ?? "tree"),
        ),
    },
    maxSessions: options.limit ?? 2000,
    onTools: (tools) => {
      optionsForTools = tools;
    },
    fail: (error) => failed.push(error),
  });
  const sessions = optionsForTools.sessions() as Sessions;
  const caller = sessions.start({
    project,
    agent: "test",
    mode: options.mode ?? "accept-edits",
    model: "large",
    thinkingLevel: "high",
  }).session.id;
  const calls = new ToolCalls({ ...optionsForTools, log });
  const tokens = new TokenStore();
  const grant = (id: string) => tokens.ofSession(id) ?? tokens.issue(id, clock.now()).grant;
  const call = (name: string, args: unknown, id = caller, signal = new AbortController().signal) =>
    calls.call(grant(id), { name, args, signal, load: () => {} });
  const result = async <T = unknown>(name: string, args: unknown, id = caller): Promise<T> => {
    const answer = await call(name, args, id);
    if (!("text" in answer)) throw new Error(JSON.stringify(answer));
    expect(Buffer.byteLength(answer.text)).toBeLessThanOrEqual(8192);
    return JSON.parse(answer.text) as T;
  };
  const launch = async (input: object = {}, id = caller) =>
    result<{ session: { id: string; mode: string }; sent: boolean }>(
      "session_start",
      { text: "Build it", ...input },
      id,
    );
  const start = () => sessions.start({ project, agent: "test" }).session.id;
  const data = (id: string) => sessions.read({ sessions: [id] }).sessions[0]!.data;
  const running = async () => {
    const session = start();
    sessions.send({ session, text: "go" });
    await tick();
    return session;
  };
  const peer = setupConnection({ handlers });
  peer.hello(options.features);
  return {
    peer,
    handlers,
    /** What the server does when it stops. */
    stop: () => Promise.all(stops.map((close) => close())),
    optionsForTools,
    browser: optionsForTools.browser!(),
    high,
    db,
    attachments: optionsForTools.conversation!().attachments,
    clock,
    agent,
    limited,
    sessions,
    caller,
    logs,
    start,
    data,
    running,
    call,
    result,
    launch,
    grant,
    tokens,
    failed,
  };
}
