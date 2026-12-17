import { createHash } from "node:crypto";
import { maxItemBytes, type Answer, type KnownItem } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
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
  timeline,
  turn,
  useSessionServers,
  waitForState,
  waitForOpenRequests,
  withoutTitleOrSuggestionChanges,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

type RequestItem = Extract<KnownItem, { kind: "request" }>;

const allowOnce: Answer = { kind: "approval", choice: "once" };
const deny: Answer = { kind: "approval", choice: "deny" };

function requestItems(items: readonly KnownItem[]): RequestItem[] {
  return items.filter((item): item is RequestItem => item.kind === "request");
}

async function asked(client: ProtocolClient, session: string, script: string, count = 1) {
  await client.client.call("sessions.send", { session, text: script });
  return waitForOpenRequests(client, session, count);
}

function answer(client: ProtocolClient, session: string, request: string, given: Answer) {
  return client.client.call("sessions.answer", { session, request, answer: given });
}

async function snapshotOf(client: ProtocolClient, session: string) {
  const { entities } = await client.client.call("directory.subscribe", {});
  const entity = entities.find((each) => each.kind === "session" && each.id === session);
  if (entity?.kind !== "session") throw new Error("The session is not in the directory");
  return entity.data;
}

async function waitForEnd(client: ProtocolClient, session: string, from: number) {
  return client.waitForChange(
    () => {
      const last = states(client, session, from).at(-1);
      return last !== "working" && last !== "needs-you" ? last : undefined;
    },
    30000,
    () => `The turn did not end: ${states(client, session, from).at(-1)}`,
  );
}

describe("on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;
  let project: string;

  beforeAll(async () => {
    server = await start();
    project = await addProject(await connect());
  });

  const askingSession = (client: ProtocolClient) => startSession(client, "fake", project, "ask");

  test("an approval answered Allow once or Allow for this session runs the command, Deny declines it, and each goes needs-you, working, done", async () => {
    const client = await connect();
    for (const [label, choice, allows] of [
      ["Allow once", "once", true],
      ["Allow for this session", "session", true],
      ["Deny", "deny", false],
    ] as const) {
      const session = await askingSession(client);
      const from = client.events.length;
      const [request] = await asked(client, session, "approval");
      expect(request?.details).toMatchObject({
        kind: "approval",
        title: "Run a command",
        subject: { kind: "command", command: approvalCommand },
      });
      await waitForState(client, session, "needs-you", from);
      expect(
        await answer(client, session, request?.request as string, { kind: "approval", choice }),
      ).toEqual({});
      expect(await waitForEnd(client, session, from)).toBe("done");
      expect(states(client, session, from)).toEqual(["working", "needs-you", "working", "done"]);
      const items = known(await timeline(client, session));
      expect(requestItems(items)[0]).toMatchObject({
        outcome: "answered",
        choice: { label, allows },
      });
      const kinds = items.map((item) =>
        item.kind === "tool" ? `tool:${item.tool.kind}` : item.kind,
      );
      expect(kinds).toEqual(["user", "request", "tool:command", "agent"]);
      expect(items[2]).toMatchObject(
        allows
          ? { status: "done", tool: { command: approvalCommand } }
          : { status: "declined", duration: 0 },
      );
      if (!allows) {
        expect(items[3]).toMatchObject({
          text: `I did not run ${approvalCommand}, because it was denied.`,
        });
      }
    }
  });

  test("an edit allowed is done, and denied is declined", async () => {
    const client = await connect();
    for (const [given, status] of [
      [allowOnce, "done"],
      [deny, "declined"],
    ] as const) {
      const session = await askingSession(client);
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

  test("a question answered gets a message that repeats the answers, and one dismissed a message that says so", async () => {
    const client = await connect();
    const answers = [
      { chosen: ["pnpm"], written: "with a lockfile" },
      { chosen: ["Lint", "Tests"], written: null },
    ];
    for (const given of [answers, null]) {
      const session = await askingSession(client);
      const from = client.events.length;
      const [request] = await asked(client, session, "question");
      expect(request?.details).toEqual({ kind: "question", questions });
      await answer(client, session, request?.request as string, {
        kind: "question",
        answers: given,
      });
      expect(await waitForEnd(client, session, from)).toBe("done");
      const items = known(await timeline(client, session));
      expect(requestItems(items)[0]).toMatchObject(
        given ? { outcome: "answered", answers: given } : { outcome: "dismissed" },
      );
      expect(items.at(-1)).toMatchObject({ kind: "agent", text: answeredText(given) });
    }
  });

  test("a timeline subscriber gets the request item added, then closed, and the directory's changes, in order", async () => {
    const client = await connect();
    const session = await askingSession(client);
    await client.client.call("timeline.subscribe", { session });
    const from = client.events.length;
    const [request] = await asked(client, session, "approval");
    await answer(client, session, request?.request as string, allowOnce);
    await waitForEnd(client, session, from);
    const seen = withoutTitleOrSuggestionChanges(client, from).flatMap((event) => {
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

  test("flood-requests: 16 open, then the turn fails and all 16 are cancelled", async () => {
    const client = await connect();
    const session = await askingSession(client);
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
    const client = await connect();
    const session = await askingSession(client);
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

  test("a connection that closes leaves the request open, and a new connection answers it", async () => {
    const client = await connect();
    const session = await askingSession(client);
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

  test("the agent's process exits while a request waits: the request is cancelled and the turn fails", async () => {
    const client = await connect();
    const session = await askingSession(client);
    const from = client.events.length;
    await asked(client, session, "approval");
    const [pid] = agentPids(server, session);
    process.kill(pid as number, "SIGKILL");
    expect(await waitForEnd(client, session, from)).toBe("error");
    const items = known(await timeline(client, session));
    expect(requestItems(items)[0]).toMatchObject({ outcome: "cancelled" });
    expect(items.at(-1)).toMatchObject({ outcome: "failed" });
  });

  test("an approval of 70,000 changes is fitted, and another connection is served meanwhile", async () => {
    const client = await connect();
    const other = await connect();
    const session = await startSession(client, "approver", project);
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
    const [request] = await waitForOpenRequests(client, session);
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

describe("a server killed while a request waits", () => {
  useSessionServers();

  test("at the next start the request is cancelled, the turn interrupted, and the next send resumes", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    const [request] = await asked(client, session, "approval");
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10_000, "the server to exit");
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
  });
});
