import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  errorCode,
  type KnownItem,
  type PermissionMode,
  type QueueEntry,
  type TimelineItem,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import {
  autoCompactText,
  compactErrorText,
  compactedText,
  contextTokensAfterCompaction,
  contextTokensBeforeCompaction,
  contextWindow,
  localOutputText,
  refusedModelText,
  startFoldersFile,
  steerClosingText,
  steerLateText,
  steerReply,
} from "./claude-code-stand-in-scripts.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  home,
  known,
  refusal,
  sleep,
  start,
  startSession,
  states,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

const claude = (client: ProtocolClient, mode: PermissionMode = "full-access", project?: string) =>
  startSession(client, claudeCodeId, project, mode);

const send = (
  client: ProtocolClient,
  session: string,
  text: string,
  delivery?: "start" | "queue" | "steer",
  attachments?: readonly string[],
) =>
  client.client.call("sessions.send", {
    session,
    text,
    ...(delivery === undefined ? {} : { delivery }),
    ...(attachments === undefined ? {} : { attachments: [...attachments] }),
  });

const items = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));

const queueOf = async (client: ProtocolClient, session: string): Promise<QueueEntry[]> =>
  (await client.client.call("sessions.queue", { session })).entries;

const sessionData = (client: ProtocolClient, session: string) =>
  entityData(client, "session", session);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string) {
  const begun = Date.now();
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() - begun > 60_000) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

const settled = (client: ProtocolClient, session: string, state = "done") =>
  until(
    () => sessionData(client, session),
    (data) => data.state === state && data.queue?.count === 0,
    `session ${session} to be ${state} with an empty queue`,
  );

const waitForTool = (client: ProtocolClient, session: string) =>
  until(
    () => items(client, session),
    (list) => list.some((item) => item.kind === "tool"),
    "a tool item",
  );

const kindsAndTexts = (list: KnownItem[]) =>
  list.map((item) =>
    item.kind === "user" || item.kind === "agent"
      ? `${item.kind}: ${item.text}`
      : item.kind === "tool"
        ? `tool:${item.tool.kind}`
        : item.kind,
  );

function rawMessages(session: string): Record<string, unknown>[] {
  const text = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
  return text.split("\n").flatMap((line) => {
    const at = line.indexOf(` ${session} `);
    if (at === -1) return [];
    try {
      const parsed = JSON.parse(line.slice(at + session.length + 2)) as unknown;
      return (Array.isArray(parsed) ? parsed : [parsed]) as Record<string, unknown>[];
    } catch {
      return [];
    }
  });
}

const ofStreamType = (session: string, type: string, subtype?: string) =>
  rawMessages(session).filter(
    (message) => message.type === type && (subtype === undefined || message.subtype === subtype),
  );

const turnEnds = (list: KnownItem[]) => list.filter((item) => item.kind === "turn-end");

describe("capabilities", () => {
  test("agents.list shows all seven for Claude Code", async () => {
    await start();
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === claudeCodeId)?.capabilities).toEqual({
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: false,
      subagents: true,
      stopSubagent: true,
      relayedServers: true,
      steer: true,
      images: true,
      files: true,
      commands: true,
    });
  });

  test("a Claude Code whose init does not offer to cancel queued messages: steer is false after a turn, and a steer is unsupported", async () => {
    await start("claude-code-no-cancel");
    const client = await connect();
    const listed = async () =>
      (await client.client.call("agents.list", {})).agents.find(
        (agent) => agent.id === claudeCodeId,
      )?.capabilities;
    expect((await listed())?.steer).toBe(true);
    const session = await claude(client);
    expect(await turn(client, session, "models")).toBe("done");
    expect(await listed()).toEqual({
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: false,
      subagents: true,
      stopSubagent: true,
      relayedServers: true,
      steer: false,
      images: true,
      files: true,
      commands: true,
    });
    await send(client, session, "steer");
    await waitForTool(client, session);
    expect(await refusal(send(client, session, "Also this", "steer"))).toMatchObject({
      code: errorCode.unsupported,
    });
    await settled(client, session);
  });
});

describe("steering", () => {
  test("steer with a steer during the second call: one user item after it, an answer, and one turn", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    const from = client.events.length;
    await send(client, session, "steer");
    await until(
      () => items(client, session),
      (list) => list.filter((item) => item.kind === "tool").length >= 2,
      "the second call",
    );
    await send(client, session, "Also reply blue", "steer");
    await settled(client, session);
    const list = await items(client, session);
    const steered = list.findIndex(
      (item) => item.kind === "user" && item.text === "Also reply blue",
    );
    expect(steered).toBeGreaterThan(2);
    expect(list[steered - 1]).toMatchObject({ kind: "tool" });
    expect(list[steered + 1]).toMatchObject({ kind: "agent", text: steerReply("Also reply blue") });
    expect(list.filter((item) => item.kind === "user")).toHaveLength(2);
    expect(kindsAndTexts(list).at(-1)).toBe(`agent: ${steerClosingText}`);
    expect(states(client, session, from).filter((state) => state !== "working")).toEqual(["done"]);
    expect(turnEnds(list)).toEqual([]);
  });

  test("steer with two steers: two user items, in order, each answered", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    await send(client, session, "steer");
    await waitForTool(client, session);
    await send(client, session, "first", "steer");
    await send(client, session, "second", "steer");
    await settled(client, session);
    const texts = kindsAndTexts(await items(client, session)).filter(
      (line) => line.startsWith("user") || line.startsWith("agent: Taking"),
    );
    expect(texts).toEqual([
      "user: steer",
      "user: first",
      "user: second",
      `agent: ${steerReply("first")}`,
      `agent: ${steerReply("second")}`,
    ]);
  });

  test("steer-late: two results from the stand-in, one turn on the server, ended at the second", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    const from = client.events.length;
    await send(client, session, "steer-late");
    await until(
      () => items(client, session),
      (list) => list.some((item) => item.kind === "agent" && item.text === steerLateText),
      "the first text",
    );
    await send(client, session, "One more thing", "steer");
    await settled(client, session);
    expect(kindsAndTexts(await items(client, session))).toEqual([
      "user: steer-late",
      `agent: ${steerLateText}`,
      "user: One more thing",
      `agent: ${steerReply("One more thing")}`,
    ]);
    expect(ofStreamType(session, "result")).toHaveLength(2);
    expect(states(client, session, from).filter((state) => state !== "working")).toEqual(["done"]);
  });

  test("steer stopped with a steer not yet taken: the interrupt cancels it, the turn ends stopped, it is back as a follow-up, and the stand-in plays nothing more", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client, "ask");
    await send(client, session, "steer");
    await waitForOpenRequests(client, session);
    await send(client, session, "Also reply blue", "steer");
    await server.waitForLog(/Handed the queued message \S+ of session \S+ to its agent/u);
    await client.client.call("sessions.stop", { session });
    await waitForState(client, session, "stopped");
    expect((await queueOf(client, session)).map(({ kind, text }) => ({ kind, text }))).toEqual([
      { kind: "follow-up", text: "Also reply blue" },
    ]);
    const interrupts = rawMessages(session).filter(
      (message) =>
        message.type === "control_response" &&
        "still_queued" in ((message.response as { response?: object }).response ?? {}),
    );
    expect(interrupts).toHaveLength(1);
    expect(interrupts[0]).toMatchObject({
      response: { response: { still_queued: [], cancelled: expect.any(Array) } },
    });

    expect(await turn(client, session, "models")).toBe("done");
    await settled(client, session);
    expect(
      kindsAndTexts(await items(client, session)).filter((line) => line.startsWith("user")),
    ).toEqual(["user: steer", "user: models", "user: Also reply blue"]);
    expect(ofStreamType(session, "system", "init")).toHaveLength(3);
    expect(ofStreamType(session, "result")).toHaveLength(3);
    expect(agentPids(server, session)).toHaveLength(1);
  });

  test("a steer the interrupt's receipt still lists as queued: the turn ends stopped, the steer is a follow-up once, and the next message runs in a new process", async () => {
    const server = await start("claude-code-keeps-queued");
    const client = await connect();
    const session = await claude(client);
    await send(client, session, "steer");
    await waitForTool(client, session);
    await send(client, session, "Also reply blue", "steer");
    await server.waitForLog(/Handed the queued message \S+ of session \S+ to its agent/u);
    await client.client.call("sessions.stop", { session });
    await waitForState(client, session, "stopped");
    expect((await queueOf(client, session)).map(({ kind, text }) => ({ kind, text }))).toEqual([
      { kind: "follow-up", text: "Also reply blue" },
    ]);
    expect(await turn(client, session, "models")).toBe("done");
    await settled(client, session);
    expect(
      kindsAndTexts(await items(client, session)).filter((line) => line.startsWith("user")),
    ).toEqual(["user: steer", "user: models", "user: Also reply blue"]);
    expect(agentPids(server, session)).toHaveLength(2);
  });
});

describe("models and effort", () => {
  test("models after a start with a model and high reports both; after a switch to a model with no levels and a null level, the new model and no effort", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const { session } = await client.client.call("sessions.start", {
      project,
      agent: claudeCodeId,
      model: "stand-in-refused",
      thinkingLevel: "high",
    });
    expect(await turn(client, session.id, "models")).toBe("done");
    const reply = async () => kindsAndTexts(await items(client, session.id)).at(-1);
    expect(await reply()).toBe("agent: model: stand-in-refused\neffort: high");
    expect(
      await client.client.call("sessions.setModel", {
        session: session.id,
        model: "stand-in-small",
        thinkingLevel: null,
      }),
    ).toEqual({});
    expect(await turn(client, session.id, "models")).toBe("done");
    expect(await reply()).toBe("agent: model: stand-in-small\neffort: default");
    expect(await sessionData(client, session.id)).toMatchObject({
      model: "stand-in-small",
      thinkingLevel: null,
    });
  });

  test("a switch the stand-in refuses: model_unavailable with its text, and the stored model stays", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const { session } = await client.client.call("sessions.start", {
      project,
      agent: claudeCodeId,
      model: "default",
      thinkingLevel: "low",
    });
    expect(await turn(client, session.id, "models")).toBe("done");
    expect(
      await refusal(
        client.client.call("sessions.setModel", {
          session: session.id,
          model: "stand-in-refused",
          thinkingLevel: null,
        }),
      ),
    ).toEqual({ code: errorCode.modelUnavailable, message: refusedModelText });
    expect(await sessionData(client, session.id)).toMatchObject({
      model: "default",
      thinkingLevel: "low",
    });
  });

  test("agents.models lists the stand-in's three models, and twice within 10 minutes starts one listing process, which is gone", async () => {
    await start();
    const client = await connect();
    const first = await client.client.call("agents.models", { agent: claudeCodeId });
    const second = await client.client.call("agents.models", { agent: claudeCodeId });
    expect(second).toEqual(first);
    expect(first.models).toEqual([
      {
        id: "default",
        name: "Default (recommended)",
        description: "The stand-in's own choice",
        default: true,
        thinkingLevels: [
          { id: "low", name: "Low" },
          { id: "medium", name: "Medium" },
          { id: "high", name: "High" },
          { id: "xhigh", name: "Extra high" },
          { id: "max", name: "Max" },
        ],
        defaultThinkingLevel: null,
      },
      {
        id: "stand-in-small",
        name: "Stand-in small",
        description: null,
        default: false,
        thinkingLevels: [],
        defaultThinkingLevel: null,
      },
      {
        id: "stand-in-refused",
        name: "Stand-in refused",
        description: "A model the stand-in will not switch to",
        default: false,
        thinkingLevels: [
          { id: "low", name: "Low" },
          { id: "medium", name: "Medium" },
          { id: "high", name: "High" },
          { id: "ultra", name: "ultra" },
        ],
        defaultThinkingLevel: null,
      },
    ]);
    const starts = readFileSync(join(home, startFoldersFile), "utf8").trim().split("\n");
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatch(/whaleshark-models-/u);
    expect(existsSync(starts[0] as string)).toBe(false);
    expect(existsSync(join(home, ".claude-stand-in"))).toBe(false);
  });
});

type Compaction = Extract<KnownItem, { kind: "compaction" }>;

const compactions = async (client: ProtocolClient, session: string) =>
  (await items(client, session)).filter((item): item is Compaction => item.kind === "compaction");

describe("compaction and the context figure", () => {
  test("compact: a manual compaction, done with tokens, and a smaller context figure after it", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "models")).toBe("done");
    await until(
      () => sessionData(client, session),
      (data) => data.context !== null,
      "the context figure",
    );
    expect((await sessionData(client, session)).context).toEqual({
      used: contextTokensBeforeCompaction,
      limit: contextWindow,
    });
    expect(await client.client.call("sessions.compact", { session })).toEqual({});
    await settled(client, session);
    const [compaction] = await compactions(client, session);
    expect(compaction).toMatchObject({
      trigger: "manual",
      status: "done",
      tokensBefore: contextTokensBeforeCompaction,
      tokensAfter: contextTokensAfterCompaction,
    });
    await until(
      () => sessionData(client, session),
      (data) => data.context?.used === contextTokensAfterCompaction,
      "the context figure after the compaction",
    );
    expect(kindsAndTexts(await items(client, session))).not.toContain(`agent: ${compactedText}`);
  });

  test.each([
    [
      "fails",
      "claude-code-no-context",
      /Claude Code could not report its context usage: "The stand-in does not report its context usage", in session \S+/u,
    ],
    [
      "gets no answer in 5 seconds",
      "claude-code-silent-context",
      /Claude Code did not report its context usage within 5 seconds, in session \S+/u,
    ],
  ])(
    "a context call that %s is logged, leaves the figure unknown, and the next turn runs",
    async (_, setup, line) => {
      const server = await start(setup);
      const client = await connect();
      const session = await claude(client);
      expect(await turn(client, session, "models")).toBe("done");
      await server.waitForLog(line);
      expect(await turn(client, session, "models")).toBe("done");
      expect((await sessionData(client, session)).context).toBeNull();
    },
  );

  test("compact-auto: an auto compaction inside a turn the user started", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "compact-auto")).toBe("done");
    expect(kindsAndTexts(await items(client, session))).toEqual([
      "user: compact-auto",
      `agent: ${autoCompactText[0]}`,
      "compaction",
      `agent: ${autoCompactText[1]}`,
    ]);
    expect(await compactions(client, session)).toEqual([
      expect.objectContaining({
        trigger: "auto",
        status: "done",
        tokensAfter: contextTokensAfterCompaction,
      }),
    ]);
  });

  test("compact-fail: the item is failed with the stand-in's error", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "compact-fail")).toBe("done");
    expect(await compactions(client, session)).toEqual([
      expect.objectContaining({ status: "failed", error: compactErrorText }),
    ]);
  });
});

describe("commands", () => {
  test("commands: sessions.commands returns the changed list without the terminal's commands, and the local output is an agent item", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "models")).toBe("done");
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      known: true,
      commands: [
        {
          name: "compact",
          description: "Clear the conversation but keep a summary in context",
          hint: "<optional instructions>",
        },
        { name: "review", description: "Review a pull request", hint: null },
      ],
    });
    expect(await turn(client, session, "commands")).toBe("done");
    const { commands } = await client.client.call("sessions.commands", { session });
    expect(commands.map((command) => command.name)).toEqual(["compact", "review", "deploy"]);
    expect((await items(client, session)).at(-1)).toMatchObject({
      kind: "agent",
      author: "Claude Code",
      model: null,
      text: localOutputText,
      streaming: false,
    });
  });
});

describe("attachments", () => {
  const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const png = (size: number, fill: number) => {
    const bytes = Buffer.alloc(size, fill);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return bytes;
  };
  const jpeg = (size: number) => {
    const bytes = Buffer.alloc(size, 3);
    bytes.set([0xff, 0xd8, 0xff]);
    return bytes;
  };

  test("look with two images and one file: both media types, sizes and bytes, and the file's path", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    const first = png(4000, 1);
    const second = jpeg(2500);
    const upload = async (name: string, bytes: Uint8Array) =>
      (await client.client.upload({ name, bytes })).attachment;
    const image = await upload("shot.png", first);
    const file = await upload("notes.txt", Buffer.from("notes"));
    const photo = await upload("photo.jpg", second);
    await send(client, session, "look", undefined, [image.id, file.id, photo.id]);
    await settled(client, session);
    const reply = (await items(client, session)).at(-1) as TimelineItem & { text: string };
    const lines = reply.text.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(new RegExp(`^Attached file: ${dataDir}/attachments/${file.id}/`, "u"));
    expect(lines.slice(1)).toEqual([
      `image/png ${first.length} bytes sha256 ${sha256(first)}`,
      `image/jpeg ${second.length} bytes sha256 ${sha256(second)}`,
    ]);
  });
});
