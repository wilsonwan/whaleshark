import type { DatabaseSync } from "node:sqlite";
import type { AgentCapabilities, KnownItem, SessionEntity } from "@whaleshark/protocol";
import type { AgentAdapter } from "../adapter.ts";
import { AgentModes } from "../agent-modes.ts";
import { Directory } from "../directory.ts";
import { maxProjects, Projects } from "../projects.ts";
import { entryText } from "../raw-log.ts";
import {
  idleCloseMs,
  maxQueued,
  maxSessions,
  Sessions,
  type SessionsOptions,
} from "../sessions.ts";
import { memoryDatabase } from "../test-connection.ts";
import type { AgentVariablesReader } from "../variables.ts";
import {
  everyMode,
  MemoryProcesses,
  TestClock,
  testAdapter,
  testAttachments,
  testPages,
} from "../test-sessions.ts";
import {
  agentClosedText,
  endCalls,
  stoppingText,
  ToolCalls,
  turnEndedText,
  turnStoppedText,
  type CallResult,
} from "./calls.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import type { SessionTools } from "./endpoint.ts";
import { TokenStore, type Grant } from "./tokens.ts";

export const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
export const tick = () => new Promise((resolve) => setImmediate(resolve));

export const label = "Registry token";
export const reason = "To publish the package";
export const given = 'tok"en\\ wörd-7 🐋';

export type RequestItem = Extract<KnownItem, { kind: "request" }>;

export function setup(
  options: {
    others?: AgentAdapter[];
    continueAfterLimit?: boolean;
    db?: DatabaseSync;
    clock?: TestClock;
    dataDir?: string;
    copies?: true;
    pages?: SessionsOptions["pages"];
    capabilities?: Partial<AgentCapabilities>;
    promptSuggestions?: boolean;
    variables?: AgentVariablesReader;
  } = {},
) {
  const db = options.db ?? memoryDatabase();
  if (!options.db) {
    db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
      projectId,
      "api",
      "/srv/api",
      "trusted",
    );
  }
  const clock = options.clock ?? new TestClock();
  const directory = new Directory();
  const logs: string[] = [];
  const raw: string[] = [];
  const published: string[] = [];
  const failed: unknown[] = [];
  const test = testAdapter("test", everyMode, options.capabilities);
  const gates: { close?: Promise<void> } = {};
  const adapter: AgentAdapter = {
    ...test.adapter,
    copies: options.copies,
    tools: "http",
    async open(openOptions) {
      const session = await test.adapter.open(openOptions);
      return {
        ...session,
        close: async () => {
          await gates.close;
          return session.close();
        },
      };
    },
  };
  const tokens = new TokenStore();
  const revoke = (grant: Grant) => {
    if (grant.revoked) return;
    tokens.remove(grant);
    endCalls(grant, agentClosedText);
  };
  const catalogue = catalogueOf(firstTools());
  const tools: SessionTools = {
    grant: (session) => {
      const earlier = tokens.ofSession(session);
      if (earlier !== undefined) revoke(earlier);
      const { token, grant } = tokens.issue(session, clock.now());
      return {
        tools: {
          url: "http://127.0.0.1:9/mcp",
          token,
          servers: [],
          preAllowed: catalogue.preAllowed,
        },
        revoke: () => revoke(grant),
      };
    },
    turnEnded: (session, stopped) => {
      const grant = tokens.ofSession(session);
      if (grant === undefined) return;
      endCalls(grant, stopped ? turnStoppedText : turnEndedText, (call) => call.needsTurn);
    },
  };
  const stopTools = () => {
    for (const grant of tokens.all()) endCalls(grant, stoppingText);
  };
  const projects = new Projects({
    db,
    directory,
    log: (line) => logs.push(line),
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  const adapters = [adapter, ...(options.others ?? [])];
  const sessions: Sessions = new Sessions({
    limitSettings: () => ({ continueAfterLimit: options.continueAfterLimit }),
    promptSuggestions: () => options.promptSuggestions ?? false,
    variables: options.variables,
    tools,
    db,
    directory,
    adapters,
    limit: maxSessions,
    maxQueued,
    projects,
    modes: new AgentModes(adapters, (line) => logs.push(line)),
    defaultMode: () => "full-access",
    log: (line) => logs.push(line),
    rawLog: { write: (_, text) => raw.push(entryText(text)) },
    environment: () => Promise.resolve({ PATH: "/usr/bin" }),
    fail: (error) => failed.push(error),
    processes: new MemoryProcesses(),
    idleCloseMs,
    models: { checkChoice: async () => undefined },
    attachments: testAttachments(db, clock, options.dataDir ? { dataDir: options.dataDir } : {}),
    pages: options.pages ?? testPages,
    clock,
  });
  const calls = new ToolCalls({
    catalogue,
    sessions: () => sessions,
    clock,
    log: (line) => logs.push(line),
  });
  sessions.recover();
  projects.load();
  sessions.load();

  const items = (id: string) => sessions.fetch({ session: id }).items as KnownItem[];
  const requests = (id: string) =>
    items(id).filter((item): item is RequestItem => item.kind === "request");
  const data = (id: string) => (directory.get("session", id) as SessionEntity | undefined)?.data;
  const started = async () => {
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.subscribe({ session: id }, (change) => published.push(JSON.stringify(change)));
    sessions.send({ session: id, text: "go" });
    await tick();
    return id;
  };
  const call = (id: string, name: string, args: unknown, controller = new AbortController()) => {
    const grant = tokens.ofSession(id);
    if (grant === undefined) throw new Error("The session has no token");
    const result: Promise<CallResult> = calls.call(grant, {
      name,
      args,
      signal: controller.signal,
      load: () => {},
    });
    return { result, cancel: () => controller.abort() };
  };
  const ask = async (
    id: string,
    args: unknown = { label, reason },
    controller = new AbortController(),
  ) => {
    const asking = call(id, "ask_for_secret", args, controller);
    await tick();
    return asking;
  };
  const answer = (id: string, request: string, answer: unknown) =>
    sessions.answer({ session: id, request, answer } as Parameters<Sessions["answer"]>[0]);
  const openRequest = (id: string) => {
    const open = requests(id)
      .filter((item) => item.outcome === "open")
      .at(-1);
    if (open === undefined) throw new Error("No request is open");
    return open.request;
  };
  const dump = () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name));
    return tables
      .map((table) =>
        JSON.stringify(db.prepare(`SELECT * FROM "${table}"`).all(), (_, value: unknown) =>
          typeof value === "bigint" ? String(value) : value,
        ),
      )
      .join("\n");
  };
  return {
    db,
    clock,
    directory,
    logs,
    raw,
    published,
    failed,
    gates,
    projects,
    tokens,
    sessions,
    items,
    requests,
    data,
    started,
    call,
    ask,
    answer,
    openRequest,
    stopTools,
    dump,
    ...test,
  };
}

export type Context = ReturnType<typeof setup>;
