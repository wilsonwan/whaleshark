import { onTestFinished } from "vite-plus/test";
import type {
  Entity,
  KnownItem,
  MethodName,
  Mission,
  MissionThread,
  ParsedParams,
  Result,
} from "@whaleshark/protocol";
import type { AdapterEvent } from "../adapter.ts";
import type { Sessions } from "../sessions.ts";
import { memoryDatabase } from "../test-connection.ts";
import { project, setup as sessionSetup } from "../tools/test-session-tools.ts";
import { quietMs } from "./missions.ts";
import { settle } from "./test-missions.ts";

type Answer<M extends MethodName> = {
  result?: Result<M>;
  error?: { code: string; message: string };
};

type MissionData = Extract<Entity, { kind: "mission" }>["data"];

export const question: AdapterEvent = {
  type: "request",
  key: "question",
  details: {
    kind: "question",
    questions: [
      { text: "Which colour?", header: null, options: [], multiple: false, written: true },
    ],
  },
};
export const approval: AdapterEvent = {
  type: "request",
  key: "approval",
  details: {
    kind: "approval",
    title: "Run this command?",
    reason: null,
    subject: { kind: "command", command: "pnpm release" },
    choices: [
      { id: "allow", label: "Allow", allows: true },
      { id: "deny", label: "Deny", allows: false },
    ],
  },
};
export const blue = { kind: "question", answers: [{ chosen: [], written: "Blue" }] };

/** A database that outlives one server, for a test that starts another on it. */
export function sharedDatabase() {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const add = db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)");
  add.run(project, "API", "/srv/api", "trusted");
  add.run("other", "Another", "/srv/other", "ask");
  return db;
}

/** A server with a client that follows the directory, and what tests of a project do with both. */
export async function setup(options: Parameters<typeof sessionSetup>[0] = {}) {
  const h = sessionSetup(options);
  let last = 0;
  /** Sends a request and gives its reply once it comes. */
  const send = async <M extends MethodName>(method: M, params: unknown) => {
    const id = ++last;
    h.peer.request(id, method, params);
    await settle();
    return async () => (await h.peer.reply(id)) as Answer<M>;
  };
  const request = async <M extends MethodName>(method: M, params: unknown) =>
    (await send(method, params))();
  const ask = async <M extends MethodName>(method: M, params: unknown) => {
    const { result, error } = await request(method, params);
    if (error) throw new Error(`${error.code}: ${error.message}`);
    return result!;
  };
  const refused = async <M extends MethodName>(method: M, params: unknown) =>
    (await request(method, params)).error?.code;

  await ask("directory.subscribe", {});
  type Shown = { kind: string; id: string; data: unknown };
  const shown = (kind: string, id: string) =>
    h.peer.sent
      .flatMap((message) =>
        message.type === "event" && message.name === "directory.changed"
          ? (message.data as { entities: Shown[] }).entities
          : [],
      )
      .findLast((entity) => entity.kind === kind && entity.id === id)?.data;

  const agentOf = (session: string) => {
    const found = h.agent.opened.filter(({ options }) => options.sessionId === session).at(-1);
    if (!found) throw new Error("The agent of the session is not open");
    return found;
  };
  const report = (session: string, event: AdapterEvent) => agentOf(session).options.report(event);
  let items = 0;
  const say = (session: string, text: string, streaming = false) =>
    report(session, {
      type: "item-added",
      key: String(++items),
      content: { kind: "agent", author: "Tester", model: null, streaming, text },
    });
  const end = async (session: string, text?: string) => {
    if (text !== undefined) say(session, text);
    report(session, { type: "turn-ended", outcome: "done" });
    await settle();
  };
  const fail = async (session: string, limit?: { resetsAt: number }) => {
    report(session, { type: "turn-ended", outcome: "failed", error: "It broke", limit });
    await settle();
  };
  const interrupted = async (...sessions: string[]) => {
    for (const session of sessions) report(session, { type: "turn-ended", outcome: "interrupted" });
    await settle();
  };
  const wake = async (ms = quietMs) => {
    h.clock.advance(ms);
    await settle();
  };
  const itemsOf = (session: string) => h.sessions.fetch({ session }).items as KnownItem[];
  const turnEnd = (session: string) =>
    itemsOf(session).findLast((item) => item.kind === "turn-end");
  const messages = (session: string) =>
    itemsOf(session).flatMap((item) => (item.kind === "user" ? [item.text] : []));

  /** A project whose coordinator is at work, with a thread at work for each title. */
  const begin = async (
    titles: readonly string[],
    changes: Partial<ParsedParams<"missions.create">> = {},
  ) => {
    const agent = { agent: "test", model: null, thinkingLevel: null };
    const { mission } = await ask("missions.create", {
      title: "The new shop",
      icon: "🛒",
      goal: "People can order in the new shop.",
      folders: [project],
      coordinator: agent,
      worker: agent,
      mode: "auto",
      ...changes,
    });
    const chief = mission.session!;
    const { parts } = titles.length
      ? await h.result<{ parts: { id: string }[] }>(
          "mission_part",
          { parts: titles.map((title) => ({ title })) },
          chief,
        )
      : { parts: [] };
    const threads: string[] = [];
    for (const part of parts) threads.push(await launch(chief, part.id));
    return { id: mission.id, chief, parts: parts.map((part) => part.id), threads };
  };
  const launch = async (chief: string, part: string) => {
    const { session } = await h.result<{ session: { id: string } }>(
      "mission_start_session",
      { part, text: "Build it" },
      chief,
    );
    await settle();
    return session.id;
  };
  const subagent = async (parent: string) => {
    const { session } = await h.result<{ session: { id: string } }>(
      "subagent_start",
      { text: "Look" },
      parent,
    );
    await settle();
    return session.id;
  };

  return {
    ...h,
    sessions: h.sessions as Sessions,
    send,
    request,
    ask,
    refused,
    agentOf,
    report,
    say,
    end,
    fail,
    interrupted,
    wake,
    itemsOf,
    turnEnd,
    messages,
    begin,
    launch,
    subagent,
    project: (id: string) => shown("mission", id) as MissionData,
    thread: (part: string) => shown("mission-thread", part) as MissionThread,
    pause: (id: string, paused = true) => send("missions.pause", { id, paused }),
    /** Pauses, and lets the agents that are asked to stop answer that they did. */
    pauseAll: async (id: string, ...working: string[]): Promise<Mission> => {
      const reply = await send("missions.pause", { id, paused: true });
      await interrupted(...working);
      const { result, error } = await reply();
      if (error) throw new Error(error.message);
      return result!.mission;
    },
    resume: async (id: string) => (await ask("missions.pause", { id, paused: false })).mission,
  };
}
export type Harness = Awaited<ReturnType<typeof setup>>;
