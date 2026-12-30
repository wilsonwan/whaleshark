import { vi } from "vite-plus/test";
import type { LinkedPullRequest, MissionThread, ParsedParams, Result } from "@whaleshark/protocol";
import type { AdapterEvent } from "../adapter.ts";
import type { PullDetails } from "../forge.ts";
import { tick } from "../tools/test-secrets.ts";
import { project, setup as sessionSetup } from "../tools/test-session-tools.ts";
import { quietMs } from "./missions.ts";
import { MissionStore, newId } from "./store.ts";

type MissionMethod = Extract<keyof typeof methodNames, string>;
const methodNames = {
  "savedSettings.put": 1,
  "notifications.subscribe": 1,
  "directory.subscribe": 1,
  "hub.follow": 1,
  "projects.remove": 1,
  "pullRequests.watch": 1,
  "missions.create": 1,
  "settings.update": 1,
  "missions.update": 1,
  "missions.pause": 1,
  "missions.goOn": 1,
  "missions.get": 1,
  "missions.threads": 1,
  "missions.usage": 1,
  "missions.changeThread": 1,
  "missions.startThreads": 1,
  "missions.changeTask": 1,
  "missions.addSession": 1,
  "missions.takeOut": 1,
  "missions.undoRules": 1,
  "missions.archive": 1,
  "missions.answer": 1,
  "missions.keepDecision": 1,
  "missions.seen": 1,
  "missions.readFile": 1,
  "missions.writeFile": 1,
  "missions.library": 1,
  "missions.libraryRemoved": 1,
  "missions.libraryAdd": 1,
  "missions.libraryFolder": 1,
  "missions.libraryPin": 1,
  "missions.libraryRemove": 1,
  "media.read": 1,
  "attachments.upload": 1,
  "sessions.setMode": 1,
  "sessions.archive": 1,
  "sessions.send": 1,
  "sessions.sendQueued": 1,
  "sessions.editQueued": 1,
  "sessions.answer": 1,
  "sessions.goBack": 1,
  "sessions.compact": 1,
  "sessions.rename": 1,
  "sessions.suggestName": 1,
  "sessions.pin": 1,
  "schedules.create": 1,
  "schedules.update": 1,
} as const;

export const settle = async () => {
  for (let i = 0; i < 12; i++) await tick();
};

export const agent = { agent: "test", model: null, thinkingLevel: null };
export const definition = {
  title: "The new shop",
  icon: "🛒",
  goal: "People can order in the new shop.",
  folders: [project],
  coordinator: { ...agent, model: "large", thinkingLevel: "high" },
  worker: { ...agent, model: "small" },
};

export const setup = (options: Parameters<typeof sessionSetup>[0] = {}) =>
  withMissions(sessionSetup(options));

/** What tests of a project do with a server that has a client. */
export function withMissions(h: ReturnType<typeof sessionSetup>) {
  let last = 0;
  const request = async <M extends MissionMethod>(
    method: M,
    params: unknown,
    meanwhile?: () => Promise<void>,
  ) => {
    const id = ++last;
    h.peer.request(id, method, params);
    await settle();
    await meanwhile?.();
    return (await h.peer.reply(id)) as {
      result?: Result<M>;
      error?: { code: string; message: string };
    };
  };
  const ask = async <M extends MissionMethod>(method: M, params: unknown) => {
    const { result, error } = await request(method, params);
    if (error) throw new Error(`${error.code}: ${error.message}`);
    return result!;
  };
  const agentOf = (session: string) => {
    const found = [...h.agent.opened, ...h.limited.opened]
      .filter(({ options }) => options.sessionId === session)
      .at(-1);
    if (!found) throw new Error("The agent of the session is not open");
    return found;
  };
  const report = (session: string, event: AdapterEvent) => agentOf(session).options.report(event);
  let items = 0;
  const say = (session: string, text: string) =>
    report(session, {
      type: "item-added",
      key: String(++items),
      content: { kind: "agent", author: "Tester", model: null, streaming: false, text },
    });
  const end = async (session: string, text?: string) => {
    if (text !== undefined) say(session, text);
    report(session, { type: "turn-ended", outcome: "done" });
    await settle();
  };
  const wake = async (ms = quietMs) => {
    h.clock.advance(ms);
    await settle();
  };
  const chat = (session: string) =>
    h.sessions.fetch({ session }).items.flatMap((item) => (item.kind === "user" ? [item] : []));
  return { ...h, request, ask, agentOf, report, say, end, wake, chat };
}
export type Harness = ReturnType<typeof setup>;

/** A server that knows these folders too. */
export function withFolders(
  options: Parameters<typeof setup>[0],
  ...folders: readonly (readonly [id: string, name: string, path: string])[]
) {
  const { db } = setup();
  const add = db.prepare(
    "INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, 'trusted')",
  );
  for (const folder of folders) add.run(...folder);
  return setup({ ...options, db });
}

export async function begin(
  h: Harness,
  changes: Partial<ParsedParams<"missions.create">> = {},
): Promise<{ id: string; chief: string }> {
  const { mission } = await h.ask("missions.create", { ...definition, mode: "auto", ...changes });
  return { id: mission.id, chief: mission.session! };
}

export async function addParts(h: Harness, chief: string, ...titles: string[]) {
  const { parts } = await h.result<{ parts: { id: string }[] }>(
    "mission_part",
    { parts: titles.map((title) => ({ title })) },
    chief,
  );
  return parts.map(({ id }) => id);
}

/** Holds the next session back, as when the copy of its folder is still being made. */
export function holdNextSession(h: Harness) {
  const start = h.sessions.start.bind(h.sessions);
  let settled!: { resolve: () => void; reject: (error: Error) => void };
  const made = new Promise<void>((resolve, reject) => (settled = { resolve, reject }));
  vi.spyOn(h.sessions, "start").mockImplementationOnce(
    (params) => made.then(() => start(params)) as unknown as ReturnType<typeof start>,
  );
  return settled;
}

export async function launchPart(
  h: Harness,
  chief: string,
  part: string | undefined,
  input: object = {},
) {
  const { session } = await h.result<{ session: { id: string } }>(
    "mission_start_session",
    { part, text: "Build it", ...input },
    chief,
  );
  await settle();
  return session.id;
}

export interface Started {
  thread: string;
  session: { id: string; title: string; agent: string; model: string | null };
  passedOn?: string;
}

/** Starts a thread with a title, the way the coordinator does. */
export async function start(h: Harness, chief: string, title: string, input: object = {}) {
  const result = await h.result<Started>(
    "mission_start_session",
    { title, text: `Do ${title}`, ...input },
    chief,
  );
  await settle();
  return { ...result, id: result.thread, session: result.session.id };
}

export const followUp = (h: Harness, chief: string, input: object) =>
  h.result<{ thread: string; session: string; delivery: string; passedOn?: string }>(
    "mission_follow_up",
    input,
    chief,
  );

export const refused = async (h: Harness, chief: string, tool: string, input: object) => {
  const answer = await h.call(tool, input, chief);
  if (!("error" in answer)) throw new Error(`Not refused: ${JSON.stringify(answer)}`);
  return answer.error;
};
export const lines = (h: Harness, chief: string) =>
  h.sessions
    .fetch({ session: chief })
    .items.flatMap((item) =>
      item.kind === "threads" ? item.threads.map(({ id }) => `${item.act} ${id}`) : [],
    );
export const turns = (h: Harness, session: string) => h.agentOf(session).turns;
export const failed = { type: "turn-ended", outcome: "failed", error: "No connection" } as const;
export const fail = async (h: Harness, session: string) => {
  h.report(session, failed);
  await settle();
};

/** The person writes to a chat that can go back to before this message. */
export async function write(h: Harness, session: string, text: string, more: object = {}) {
  await h.ask("sessions.send", { session, text, ...more });
  await settle();
  h.report(session, { type: "reference", reference: `after ${text}` });
  h.report(session, { type: "point", point: { before: text } });
}
export const lastItem = (h: Harness, session: string) => h.chat(session).at(-1)!.id;

/** A project whose agents can go back. */
export async function going(...titles: string[]) {
  const h = setup();
  Object.assign(h.agent.adapter, { copies: true });
  const { id, chief } = await begin(h);
  h.report(chief, { type: "reference", reference: "chief" });
  const threads = [];
  for (const title of titles) threads.push(await start(h, chief, title));
  await h.end(chief);
  return { h, id, chief, threads };
}

interface Written {
  state?: "done" | "next";
  title?: string;
  /** When the first of them came to rest. Each other did a millisecond after the one before. */
  from?: number;
  by?: "person" | "coordinator" | "quiet";
}

/** Writes parts without a session to the end of the plan, as many as there are. */
export function writeParts(h: Harness, id: string, count: number, written: Written = {}): string[] {
  const { state = "done", title = "Old", from = h.clock.now(), by = "coordinator" } = written;
  const store = new MissionStore(h.db);
  return Array.from({ length: count }, (_, index) => {
    const at = from + index;
    const part = { id: newId(), title: `${title} ${index}`, detail: "", note: "", updatedAt: at };
    store.savePart(id, { ...part, state });
    store.keepThread(id, part, at);
    if (state === "done") store.resolveThread(id, part.id, by, at, at);
    return part.id;
  });
}

/** Links a pull request to a session, or changes the one with its number. */
export function savePull(h: Harness, session: string) {
  return (
    state: LinkedPullRequest["state"],
    {
      failed = 0,
      held = 0,
      passed = 0,
      number = 7,
      details,
    }: {
      failed?: number;
      held?: number;
      passed?: number;
      number?: number;
      details?: PullDetails;
    } = {},
  ) =>
    h.sessions.saveLinks(
      session,
      {
        pulls: [
          {
            forge: "github",
            repository: { host: "github.com", owner: "acme", name: "widget" },
            linkedAt: 1,
            details,
            pullRequest: {
              number,
              state,
              title: "Basket",
              url: null,
              head: "basket",
              base: "main",
              checks: {
                summary: failed ? "failed" : passed ? "passed" : "pending",
                held,
                counts: { failed, passed, pending: failed || passed ? 0 : 1, skipped: 0 },
                items: [],
                truncated: false,
              },
              linkedBy: "tool",
              checkedAt: 1,
              headCommit: "a".repeat(40),
            },
          },
        ],
      },
      "named",
    );
}

type Sent = MissionThread | { removed: true };

let lastWatch = 902;

/** What the directory sends of threads and projects. */
export async function watchThreads(h: Harness) {
  const request = ++lastWatch;
  h.peer.request(request, "directory.subscribe", {});
  const { result } = await h.peer.reply(request);
  type Entity =
    | { kind: "mission-thread"; id: string; data: Sent }
    | { kind: "mission"; id: string; data: { done: number; total: number; updatedAt: number } };
  const { entities } = result as { entities: Entity[] };
  const later = () =>
    h.peer.sent.flatMap((message) =>
      message.type === "event" && message.name === "directory.changed"
        ? (message.data as { entities: Entity[] }).entities
        : [],
    );
  const threadsIn = (all: Entity[]) =>
    all.flatMap((one) => (one.kind === "mission-thread" ? [one] : []));
  const sent = () => threadsIn(later());
  const first = threadsIn(entities);
  return {
    first: new Map(first.map(({ id, data }) => [id, data])),
    sent,
    of: (id: string) => [...first, ...sent()].findLast((entity) => entity.id === id)?.data,
    missions: () =>
      [...entities, ...later()].flatMap((one) => (one.kind === "mission" ? [one] : [])),
  };
}

export const question = {
  kind: "question",
  questions: [{ text: "Which colour?", header: null, options: [], multiple: false, written: true }],
};
export const approval = {
  kind: "approval",
  title: "Run this command?",
  reason: null,
  subject: { kind: "command", command: "pnpm release" },
  choices: [
    { id: "allow", label: "Allow", allows: true },
    { id: "deny", label: "Deny", allows: false },
  ],
};
