import { createHash } from "node:crypto";
import {
  maxItemBytes,
  type Answer,
  type KnownItem,
  type SessionRequest,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  answeredText,
  approvalCommand,
  floodRequests,
  questions,
  requestedChanges,
} from "./fake-scripts.ts";
import { editorChanges } from "./test-adapters.ts";
import {
  addProject,
  agentPids,
  connect,
  known,
  refusal,
  sleep,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForState,
  withoutTitleChanges,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

type RequestItem = Extract<KnownItem, { kind: "request" }>;

const allowOnce: Answer = { kind: "approval", choice: "once" };
const deny: Answer = { kind: "approval", choice: "deny" };

function requestItems(items: readonly KnownItem[]): RequestItem[] {
  return items.filter((item): item is RequestItem => item.kind === "request");
}

async function waitForOpen(
  client: ProtocolClient,
  session: string,
  count = 1,
): Promise<RequestItem[]> {
  const started = Date.now();
  for (;;) {
    const open = requestItems(known(await timeline(client, session))).filter(
      (item) => item.outcome === "open",
    );
    if (open.length >= count) return open;
    if (Date.now() - started > 30_000) throw new Error(`${open.length} of ${count} requests open`);
    await sleep(20);
  }
}

async function asked(client: ProtocolClient, session: string, script: string, count = 1) {
  await client.client.call("sessions.send", { session, text: script });
  return waitForOpen(client, session, count);
}

function answer(client: ProtocolClient, session: string, request: string, given: Answer) {
  return client.client.call("sessions.answer", { session, request, answer: given });
}

function requestFields(client: ProtocolClient, session: string): (SessionRequest | null)[] {
  return client.events.flatMap((event) =>
    event.name === "directory.changed"
      ? event.data.entities.flatMap((entity) =>
          entity.kind === "session" && entity.id === session ? [entity.data.request ?? null] : [],
        )
      : [],
  );
}

async function snapshotOf(client: ProtocolClient, session: string) {
  const { entities } = await client.client.call("directory.subscribe", {});
  const entity = entities.find((each) => each.kind === "session" && each.id === session);
  if (entity?.kind !== "session") throw new Error("The session is not in the directory");
  return entity.data;
}

async function waitForEnd(client: ProtocolClient, session: string, from: number) {
  const started = Date.now();
  for (;;) {
    const last = states(client, session, from).at(-1);
    if (last !== undefined && last !== "working" && last !== "needs-you") return last;
    if (Date.now() - started > 30_000) throw new Error(`The turn did not end: ${String(last)}`);
    await sleep(20);
  }
}

describe("approval", () => {
  test.each([
    ["Allow once", "once"],
    ["Allow for this session", "session"],
  ])("%s runs the command, and the session goes needs-you, working, done", async (label, id) => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    const [request] = await asked(client, session, "approval");
    expect(request?.details).toMatchObject({
      kind: "approval",
      title: "Run a command",
      subject: { kind: "command", command: approvalCommand },
    });
    await waitForState(client, session, "needs-you", from);
    expect(
      await answer(client, session, request?.request as string, { kind: "approval", choice: id }),
    ).toEqual({});
    expect(await waitForEnd(client, session, from)).toBe("done");
    expect(states(client, session, from)).toEqual(["working", "needs-you", "working", "done"]);
    const items = known(await timeline(client, session));
    expect(requestItems(items)[0]).toMatchObject({
      outcome: "answered",
      choice: { label, allows: true },
    });
    const kinds = items.map((item) =>
      item.kind === "tool" ? `tool:${item.tool.kind}` : item.kind,
    );
    expect(kinds).toEqual(["user", "request", "tool:command", "agent"]);
    expect(items[2]).toMatchObject({ status: "done", tool: { command: approvalCommand } });
  });

  test("Deny adds the command as declined, and a message says it was not run", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    const [request] = await asked(client, session, "approval");
    await answer(client, session, request?.request as string, deny);
    expect(await waitForEnd(client, session, from)).toBe("done");
    const items = known(await timeline(client, session));
    expect(requestItems(items)[0]).toMatchObject({
      outcome: "answered",
      choice: { label: "Deny", allows: false },
    });
    expect(items[2]).toMatchObject({ kind: "tool", status: "declined", duration: 0 });
    expect(items[3]).toMatchObject({
      kind: "agent",
      text: `I did not run ${approvalCommand}, because it was denied.`,
    });
  });

  test("an edit allowed is done, and denied is declined", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    for (const [given, status] of [
      [allowOnce, "done"],
      [deny, "declined"],
    ] as const) {
      const session = await startSession(client, "fake", project, "ask");
      const from = client.events.length;
      const [request] = await asked(client, session, "edit");
      expect(request?.details).toMatchObject({
        kind: "approval",
        subject: { kind: "edit", changes: requestedChanges, changesOmitted: 0 },
      });
      await answer(client, session, request?.request as string, given);
      expect(await waitForEnd(client, session, from)).toBe("done");
      const items = known(await timeline(client, session));
      expect(items[2]).toMatchObject({ kind: "tool", tool: { kind: "edit" }, status });
    }
  });
});

describe("question", () => {
  test("answered: a message repeats the answers", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    const [request] = await asked(client, session, "question");
    expect(request?.details).toEqual({ kind: "question", questions });
    const answers = [
      { chosen: ["pnpm"], written: "with a lockfile" },
      { chosen: ["Lint", "Tests"], written: null },
    ];
    await answer(client, session, request?.request as string, { kind: "question", answers });
    expect(await waitForEnd(client, session, from)).toBe("done");
    const items = known(await timeline(client, session));
    expect(requestItems(items)[0]).toMatchObject({ outcome: "answered", answers });
    expect(items.at(-1)).toMatchObject({ kind: "agent", text: answeredText(answers) });
  });

  test("dismissed: a message says so", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    const [request] = await asked(client, session, "question");
    await answer(client, session, request?.request as string, { kind: "question", answers: null });
    expect(await waitForEnd(client, session, from)).toBe("done");
    const items = known(await timeline(client, session));
    expect(requestItems(items)[0]).toMatchObject({ outcome: "dismissed" });
    expect(items.at(-1)).toMatchObject({ text: answeredText(null) });
  });

  test("answers that do not fit are invalid_params, never quoted, and the question stays open", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const [request] = await asked(client, session, "question");
    const id = request?.request as string;
    const second = { chosen: ["Lint"], written: null };
    const misfits: { chosen: string[]; written: string | null }[][] = [
      [{ chosen: ["Bun-secret"], written: null }, second],
      [{ chosen: ["pnpm", "npm"], written: null }, second],
      [
        { chosen: ["pnpm"], written: null },
        { chosen: [], written: "written-secret" },
      ],
      [{ chosen: ["pnpm"], written: null }],
      [{ chosen: [], written: null }, second],
      [{ chosen: [], written: "w".repeat(10_001) }, second],
    ];
    for (const answers of misfits) {
      const refused = await refusal(answer(client, session, id, { kind: "question", answers }));
      expect(refused.code).toBe("invalid_params");
      expect(refused.message).not.toMatch(/secret|www/);
      expect(refused.message.length).toBeLessThan(200);
    }
    const [still] = await waitForOpen(client, session);
    expect(still?.request).toBe(id);
    expect(states(client, session).at(-1)).toBe("needs-you");
  });
});

describe("several requests", () => {
  test("twice answered in reverse order: the second's tool comes first, and the field names the first until it is answered", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    const [first, second] = await asked(client, session, "twice", 2);
    expect(requestFields(client, session).at(-1)?.id).toBe(first?.request);
    await answer(client, session, second?.request as string, allowOnce);
    expect(requestFields(client, session).at(-1)?.id).toBe(first?.request);
    expect(states(client, session).at(-1)).toBe("needs-you");
    await answer(client, session, first?.request as string, deny);
    expect(requestFields(client, session).at(-1)).toBeNull();
    expect(await waitForEnd(client, session, from)).toBe("done");
    const tools = known(await timeline(client, session)).filter((item) => item.kind === "tool");
    expect(tools).toMatchObject([
      { status: "done", tool: { command: "pnpm test" } },
      { status: "declined", tool: { command: "pnpm lint" } },
    ]);
  });

  test("withdraw: the request is cancelled, the session works again, then is done", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "withdraw" });
    expect(await waitForEnd(client, session, from)).toBe("done");
    expect(states(client, session, from)).toEqual(["working", "needs-you", "working", "done"]);
    const items = known(await timeline(client, session));
    const [request] = requestItems(items);
    expect(request).toMatchObject({ outcome: "cancelled" });
    expect(server.stderr()).toContain(
      `Closed the approval ${request?.request} in session ${session} as cancelled`,
    );
  });

  test("flood-requests: 16 open, then the turn fails and all 16 are cancelled", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "flood-requests" });
    expect(await waitForEnd(client, session, from)).toBe("error");
    const items = known(await timeline(client, session));
    const requests = requestItems(items);
    expect(floodRequests).toBe(17);
    expect(requests).toHaveLength(16);
    expect(requests.every((item) => item.outcome === "cancelled")).toBe(true);
    expect(items.at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: "The agent asked for more than 16 answers at once",
    });
  });

  test("bad-request: no request is shown, one line is logged, and the turn fails", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "bad-request" });
    expect(await waitForEnd(client, session, from)).toBe("error");
    const items = known(await timeline(client, session));
    expect(requestItems(items)).toEqual([]);
    expect(items.at(-1)).toMatchObject({
      outcome: "failed",
      error: "The agent asked something the server could not show",
    });
    expect(
      server
        .stderr()
        .match(new RegExp(`^Dropped an event of session ${session}: a request.*$`, "gm")),
    ).toEqual([
      `Dropped an event of session ${session}: a request whose details fail their schema`,
    ]);
    expect(server.stderr()).not.toContain("Choice 9");
  });
});

describe("two clients", () => {
  test("two answers at once, one allowing and one denying: one wins, the other is request_closed, and the agent follows the winner", async () => {
    await start();
    const client = await connect();
    const other = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    const [request] = await asked(client, session, "approval");
    const id = request?.request as string;
    const outcomes = await Promise.all(
      [answer(client, session, id, allowOnce), answer(other, session, id, deny)].map((call) =>
        call.then(
          () => "answered",
          async () => (await refusal(call)).code,
        ),
      ),
    );
    expect([...outcomes].sort()).toEqual(["answered", "request_closed"]);
    const won = outcomes.indexOf("answered");
    expect(await waitForEnd(client, session, from)).toBe("done");
    const tools = known(await timeline(client, session)).filter((item) => item.kind === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ status: won === 0 ? "done" : "declined" });
  });

  test("a connection that closes leaves the request open, and a new connection answers it", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const [request] = await asked(client, session, "approval");
    client.close();
    const later = await connect();
    expect(await snapshotOf(later, session)).toMatchObject({
      state: "needs-you",
      request: { id: request?.request, kind: "approval", seq: request?.seq },
    });
    const from = later.events.length;
    await answer(later, session, request?.request as string, allowOnce);
    expect(await waitForEnd(later, session, from)).toBe("done");
  });
});

describe("ending a turn that waits", () => {
  test("a stop cancels the request, the turn ends stopped, and a later answer is request_closed", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const [request] = await asked(client, session, "approval");
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(requestItems(items)[0]).toMatchObject({ outcome: "cancelled" });
    expect(items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
    expect(
      await refusal(answer(client, session, request?.request as string, allowOnce)),
    ).toMatchObject({ code: "request_closed" });
  });

  test("the agent's process exits: the request is cancelled and the turn fails", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const from = client.events.length;
    await asked(client, session, "approval");
    const [pid] = agentPids(server, session);
    process.kill(pid as number, "SIGKILL");
    expect(await waitForEnd(client, session, from)).toBe("error");
    const items = known(await timeline(client, session));
    expect(requestItems(items)[0]).toMatchObject({ outcome: "cancelled" });
    expect(items.at(-1)).toMatchObject({ outcome: "failed" });
  });

  test.each(["SIGTERM", "SIGKILL"] as const)(
    "a server ended with %s: at the next start the request is cancelled, the turn interrupted, and the next send resumes",
    async (signal) => {
      const server = await start();
      const client = await connect();
      const session = await startSession(client, "fake", undefined, "ask");
      const [request] = await asked(client, session, "approval");
      if (signal === "SIGTERM") {
        await stop(server);
      } else {
        server.child.kill("SIGKILL");
        await withTimeout(server.exited, 10_000, "the server to exit");
      }
      const next = await start();
      const later = await connect();
      const items = known(await timeline(later, session));
      expect(requestItems(items)[0]).toMatchObject({
        request: request?.request,
        outcome: "cancelled",
      });
      expect(items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
      expect(await snapshotOf(later, session)).toMatchObject({ state: "stopped", request: null });
      expect(next.stderr()).toContain(
        `Closed the approval ${request?.request} in session ${session} as cancelled`,
      );
      expect(
        await refusal(answer(later, session, request?.request as string, allowOnce)),
      ).toMatchObject({ code: "request_closed" });
      expect(await turn(later, session, "recall")).toBe("done");
      const reference = `fake-${createHash("sha256").update(session).digest("hex")}`;
      expect(known(await timeline(later, session)).at(-1)).toMatchObject({
        text: `Opened with the reference ${reference}`,
      });
    },
  );
});

describe("the timeline and the directory", () => {
  test("a subscriber gets the request item added, then closed, and the directory's changes, in order", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    await client.client.call("timeline.subscribe", { session });
    const from = client.events.length;
    const [request] = await asked(client, session, "approval");
    await answer(client, session, request?.request as string, allowOnce);
    await waitForEnd(client, session, from);
    const seen = withoutTitleChanges(client, from).flatMap((event) => {
      if (event.name === "timeline.changed") {
        return event.data.items.flatMap((item) =>
          item.kind === "request" ? [`item:${item.outcome}`] : [],
        );
      }
      if (event.name !== "directory.changed") return [];
      return event.data.entities.flatMap((entity) =>
        entity.kind === "session" && entity.id === session ? [`state:${entity.data.state}`] : [],
      );
    });
    expect(seen).toEqual([
      "state:working",
      "item:open",
      "state:needs-you",
      "item:answered",
      "state:working",
      "state:done",
    ]);
  });
});

describe("a large request", () => {
  test("an approval of 70,000 changes is fitted, and another connection is served meanwhile", async () => {
    await start();
    const client = await connect();
    const other = await connect();
    const session = await startSession(client, "approver");
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "go" });
    let slowestPing = 0;
    while (!states(client, session, from).includes("needs-you")) {
      const sent = Date.now();
      await withTimeout(other.client.call("ping", {}), 5000, "a ping during the request");
      slowestPing = Math.max(slowestPing, Date.now() - sent);
      await sleep(10);
    }
    expect(slowestPing).toBeLessThan(2000);
    const [request] = await waitForOpen(client, session);
    expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThanOrEqual(maxItemBytes);
    if (request?.details.kind !== "approval" || request.details.subject.kind !== "edit") {
      throw new Error("expected an edit approval");
    }
    const { subject } = request.details;
    expect(subject.changes.length + subject.changesOmitted).toBe(editorChanges);
    expect(subject.changesOmitted).toBeGreaterThan(0);
    await answer(client, session, request.request, { kind: "approval", choice: "yes" });
    expect(await waitForEnd(client, session, from)).toBe("done");
  });
});
