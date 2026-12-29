import type { ParsedParams, Result } from "@whaleshark/protocol";
import type { AdapterEvent } from "../adapter.ts";
import { tick } from "../tools/test-secrets.ts";
import { project, setup as sessionSetup } from "../tools/test-session-tools.ts";
import { quietMs } from "./missions.ts";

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
  "missions.get": 1,
  "missions.threads": 1,
  "missions.usage": 1,
  "missions.changeThread": 1,
  "missions.startThreads": 1,
  "missions.changeTask": 1,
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

export function setup(options: Parameters<typeof sessionSetup>[0] = {}) {
  const h = sessionSetup(options);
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

export async function launchPart(h: Harness, chief: string, part: string, input: object = {}) {
  const { session } = await h.result<{ session: { id: string } }>(
    "mission_start_session",
    { part, text: "Build it", ...input },
    chief,
  );
  await settle();
  return session.id;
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
