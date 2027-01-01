import { describe, expect, test } from "vite-plus/test";
import { CallError, ClientConnection, type ConnectionEnd, type KnownEvent } from "./client.ts";
import { eventExamples } from "./examples.ts";
import { encodeFrame, frameHeaderLength, frameKind, preamble } from "./frame.ts";
import { encodeMessage, type Hello, type Message } from "./messages.ts";
import { MessageReader } from "./reader.ts";
import { concat } from "./test-random.ts";

const serverHello = (protocol = 1): Hello => ({
  type: "hello",
  protocol,
  features: [],
  app: { name: "fake-server", version: "9.9.9" },
});

function setup(browserPreview = false) {
  const reader = new MessageReader();
  const received: Message[] = [];
  const raw: Uint8Array[] = [];
  let closed = 0;
  const ends: ConnectionEnd[] = [];
  const events: KnownEvent[] = [];
  const unreadable: string[] = [];
  const leftOut: number[] = [];
  const client = new ClientConnection({
    browserPreview,
    browserAct: browserPreview
      ? async () => {
          throw new Error("Unexpected browser action");
        }
      : undefined,
    browserScreenshot: browserPreview
      ? async () => {
          throw new Error("Unexpected screenshot");
        }
      : undefined,
    browserOpen: browserPreview
      ? {
          async open() {
            throw new Error("Unexpected browser open");
          },
          release() {},
        }
      : undefined,
    browserRead: browserPreview
      ? async () => {
          throw new Error("Unexpected browser read");
        }
      : undefined,
    portForwardStreams: browserPreview ? { schedule: queueMicrotask } : undefined,
    unsentBytes: browserPreview ? () => 0 : undefined,
    app: { name: "test-client", version: "1.2.3" },
    write(bytes) {
      raw.push(bytes.slice());
      reader.push(bytes);
      for (let result = reader.next(); result; result = reader.next()) {
        if (result.kind !== "message")
          throw new Error(`The client broke the stream: ${result.kind}`);
        received.push(result.message);
        if (result.message.type === "hello") reader.helloAccepted();
      }
    },
    close: () => closed++,
    onEnd: (end) => ends.push(end),
    onEvent: (event) => events.push(event),
    onUnreadableEvent: (name, problem) => unreadable.push(`${name}: ${problem}`),
    onUnreadableEntities: (count) => leftOut.push(count),
  });
  return {
    client,
    events,
    unreadable,
    leftOut,
    received,
    raw,
    ends,
    closed: () => closed,
    send: (...messages: Message[]) =>
      client.receive(concat(...messages.map((message) => encodeMessage(message)))),
    sendBytes: (bytes: Uint8Array) => client.receive(bytes),
    requests: () => received.filter((message) => message.type === "request"),
  };
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(CallError);
  return (error as CallError).failure;
}

describe("client connection", () => {
  test.each([false, true])("hello with browserPreview=%s", (preview) => {
    const { client, raw, received } = setup(preview);
    client.open();
    expect(raw[0]).toEqual(preamble);
    expect(received).toEqual([
      {
        type: "hello",
        protocol: 1,
        features: [
          "dictation",
          "schedule-checks",
          "project-icons",
          "favicons",
          "dictation-engines",
          "dictation-corrections",
          "short-text-writers",
          "dictation-options",
          "checked-word-edits",
          "voice-replies",
          "question-field-start",
          "audio-attachments",
          "large-attachments",
          "favorites",
          "read-aloud",
          "automation-notifications",
          "session-links",
          "git-stop",
          "phones",
          "phone-sign-out",
          "timeline-find",
          "timeline-edits",
          "github-sign-in",
          "github-tool",
          "forge-comment-kind",
          "forge-start-remote",
          "forge-comparison",
          "forge-confirmation",
          "forge-issue-version",
          "github-revert",
          "github-stack-merge",
          "forge-check-run",
          "forge-since-look",
          "saved-settings",
          "session-pin-order",
          "kept-filters",
          "new-folder",
          "first-commit",
          "no-folder",
          "other-computers",
          "git-switch",
          "git-create-branch",
          "git-folders",
          "git-turn-changes",
          "git-commits",
          "git-branch-review",
          "git-commit-lookup",
          "git-whitespace-only",
          "git-auto-stage",
          "pull-publish-expected",
          "git-init",
          "git-status-pages",
          "put-on-github",
          "git-push-expected",
          "git-commit-checkout",
          "git-commit-index",
          "git-push-checkout",
          "git-push-hooks",
          "review-requests",
          "pull-chains",
          "github-repositories",
          "clone-details",
          "github-run-approval",
          "hub",
          "hub-mcp",
          "hub-mcp-moves",
          "hub-devices",
          "computer-links",
          "session-servers",
          "record",
          "diagnostics",
          "record-receiver",
          "guests",
          "guest-notices",
          "guest-loans",
          "webhooks",
          "webhook-deliveries",
          "change-notices",
          "conversation-search",
          "project-conversation-search",
          "mission-conversation-search",
          "session-search",
          "dictation-recommend",
          "folder-approvals",
          "answer-attachments",
          "question-limits",
          "say-instead",
          "subagent-steps",
          "background-requests",
          "shared-projects",
          "composer-references",
          "side-chats",
          "side-chat-list",
          "quick-replies",
          "replace-side-chat",
          "side-chat-keys",
          "terminal-read",
          "terminal-open-page",
          "queue-edits",
          "queue-revisions",
          "queue-action-revisions",
          "held-messages",
          "queued-file-reuse",
          "queue-actions",
          "agent-desktops",
          "desktop-control",
          "desktop-paste",
          "desktop-video",
          "devices",
          "device-test-controls",
          "device-helper-settings",
          "device-input",
          "device-pause",
          "device-use",
          "device-start",
          "device-make",
          "device-phones",
          "device-pair",
          "device-tools",
          "builds",
          "build-files",
          "proofs",
          "file-names",
          "linked-file-read",
          "file-views",
          "media",
          "cancel-upload",
          "model-comparison",
          "message-keys",
          "message-secrets",
          "changed-variables",
          "changed-settings",
          "changed-quick-replies",
          "replace-variable",
          "go-on",
          "sessions-go-on",
          "project-places",
          "project-relocation",
          "session-folder-recovery",
          "session-folder-move",
          "skills",
          "skill-text",
          "project-choices",
          "folder-agents",
          "folder-custom-icons",
          "project-removal-count",
          "folder-commands",
          "repository-defaults",
          "command-pages",
          "worktree-restore",
          "copilot-options",
          "worktree-cache-cleanup",
          "worktree-preparation",
          "worktree-setup",
          "worktree-setup-wait",
          "worktree-archive-command",
          "folder-pins",
          "folder-order",
          "folder-archive",
          "going-back",
          "guarded-edits",
          "quote-places",
          "keep-runs",
          "checked-session-actions",
          "checked-reads",
          "restore-pin",
          "manual-wake",
          "checked-session-list-writes",
          "suggest-name",
          "delete-session",
          "delete-session-files",
          "delete-session-worktree",
          "session-move",
          "session-move-history",
          "session-move-proposals",
          "session-move-settings",
          "missions",
          "mission-edits",
          "mission-looks",
          "mission-threads",
          "mission-usage",
          "mission-thread-edits",
          "mission-rule-changes",
          "mission-thread-items",
          "mission-thread-names",
          "mission-suggestions",
          "mission-folder-asks",
          "mission-notices",
          "mission-library",
          "mission-pause",
          "mission-limits",
          "mission-moves",
          "mission-kept-files",
          "mission-messages",
          "mission-names",
          "mcp-apps",
          "mcp-edits",
          "mcp-command-startup",
          "mcp-agent-add",
          "start-anew",
          "restart-agent",
          "computer-use",
          "computer-processes",
          "agent-launch",
          "agent-updates",
          "acp-offers",
          "agent-update-checks",
          "custom-acp",
          "acp-downloads",
          "acp-details",
          "acp-update-target",
          "archive-after-merge",
          "automatic-archive",
          "reset-id",
          "cli-conversations",
          "usage-choice",
          "custom-limits",
          "usage-pricing",
          "schedule-delivery",
          "git-text-rules",
          "git-auto-pull",
          "session-title-instructions",
          "pi-extension-ui",
          "pi-fast",
          "windows-shell",
          "agent-browser-access",
          ...(preview
            ? [
                "browserOpen",
                "browserScreenshot",
                "portForwardStreams",
                "portForwardFamily",
                "phoneDoor",
                "hub-reach",
                "clientRequests",
                "browserActions",
                "browserPreview",
              ]
            : []),
        ],
        app: { name: "test-client", version: "1.2.3" },
      },
    ]);
  });

  test.each([false, true])("only the server announces restart, server first=%s", (first) => {
    const fake = setup();
    if (!first) fake.client.open();
    fake.sendBytes(preamble);
    fake.send({ ...serverHello(), features: ["mission-restart", "unknown"] });
    if (first) fake.client.open();
    expect(fake.client.hello.features).not.toContain("mission-restart");
    expect(fake.client.features).toEqual(["mission-restart"]);
  });

  test("it accepts the server's hello and calls ping", async () => {
    const fake = setup();
    fake.client.open();
    fake.sendBytes(preamble);
    fake.send(serverHello());
    expect(await fake.client.ready).toEqual(serverHello());
    expect(fake.client.features).toEqual([]);
    const result = fake.client.call("ping");
    expect(fake.requests()).toEqual([{ type: "request", id: 1, method: "ping", params: {} }]);
    fake.send({ type: "reply", id: 1, result: { extra: "dropped" } });
    expect(await result).toEqual({});
  });

  test("it matches replies that arrive out of order, and uses fresh ids", async () => {
    const fake = setup();
    fake.client.open();
    fake.sendBytes(concat(preamble, encodeMessage(serverHello())));
    const calls = [fake.client.call("ping"), fake.client.call("ping"), fake.client.call("ping")];
    const ids = fake.requests().map((request) => (request.type === "request" ? request.id : -1));
    expect(new Set(ids).size).toBe(3);
    const settled: number[] = [];
    const outcomes = Promise.allSettled(
      calls.map((call, index) => call.then(() => settled.push(index))),
    );
    fake.send(
      { type: "reply", id: ids[2]!, result: {} },
      { type: "reply", id: ids[0]!, error: { code: "internal", message: "Broken" } },
      { type: "reply", id: ids[1]!, result: {} },
    );
    expect(await calls[2]).toEqual({});
    expect(await calls[1]).toEqual({});
    expect(await failure(calls[0]!)).toEqual({
      kind: "error",
      code: "internal",
      message: "Broken",
    });
    expect((await outcomes).map((result) => result.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    expect(settled).toEqual([2, 1]);
  });

  test("an unknown error code is a failure with its message", async () => {
    const fake = setup();
    fake.client.open();
    fake.sendBytes(concat(preamble, encodeMessage(serverHello())));
    const call = fake.client.call("ping");
    fake.send({ type: "reply", id: 1, error: { code: "quota_exceeded", message: "Try later" } });
    const error = await call.catch((error: unknown) => error);
    expect(error).toBeInstanceOf(CallError);
    expect((error as CallError).message).toBe("Try later");
    expect((error as CallError).failure).toEqual({
      kind: "error",
      code: "quota_exceeded",
      message: "Try later",
    });
  });

  test("it ignores an unknown event, an unknown message type and an unknown frame kind", async () => {
    const fake = setup();
    fake.client.open();
    fake.sendBytes(concat(preamble, encodeMessage(serverHello())));
    const call = fake.client.call("ping");
    fake.sendBytes(
      concat(
        encodeMessage({ type: "event", name: "something.new", data: { sequence: 1 } }),
        encodeFrame(0x01, new TextEncoder().encode('{"type":"something-new","x":1}')),
        encodeFrame(0x7f, new Uint8Array([9, 9])),
        encodeMessage({ type: "request", id: 5, method: "client.ask" }),
        encodeMessage({ type: "reply", id: 999, result: {} }),
        encodeMessage({ type: "reply", id: 1, result: {} }),
      ),
    );
    expect(await call).toEqual({});
    expect(fake.client.end).toBeUndefined();
    expect(fake.events).toEqual([]);
  });

  test("a reply whose result is not an object is a protocol error", async () => {
    const fake = setup();
    fake.client.open();
    fake.sendBytes(concat(preamble, encodeMessage(serverHello())));
    const call = fake.client.call("ping");
    fake.sendBytes(
      encodeFrame(0x01, new TextEncoder().encode('{"type":"reply","id":1,"result":[]}')),
    );
    expect(fake.client.end).toEqual({
      kind: "protocol_error",
      problem: expect.any(String) as string,
    });
    expect((await failure(call)).kind).toBe("ended");
    expect(fake.received.at(-1)).toMatchObject({ type: "bye", reason: "protocol_error" });
  });

  test("a major mismatch fails with incompatible and the server's hello", async () => {
    const fake = setup();
    fake.client.open();
    const call = fake.client.call("ping");
    fake.sendBytes(concat(preamble, encodeMessage(serverHello(2))));
    const end = { kind: "incompatible", serverHello: serverHello(2) };
    expect(await failure(fake.client.ready)).toEqual({ kind: "ended", end });
    expect(await failure(call)).toEqual({ kind: "ended", end });
    expect(fake.received.at(-1)).toMatchObject({ type: "bye", reason: "incompatible" });
    expect(fake.closed()).toBe(1);
    expect(fake.ends).toEqual([end]);
    expect((await failure(fake.client.call("ping"))).kind).toBe("ended");
  });

  test("a bye with incompatible after the server's hello is reported as incompatible", async () => {
    const other = setup();
    other.client.open();
    other.sendBytes(concat(preamble, encodeMessage(serverHello())));
    other.send({ type: "bye", reason: "incompatible", message: "No" });
    expect(other.client.end).toEqual({ kind: "incompatible", serverHello: serverHello() });
  });

  test("every waiting call fails when the stream closes", async () => {
    const fake = setup();
    fake.client.open();
    fake.sendBytes(concat(preamble, encodeMessage(serverHello())));
    const calls = [fake.client.call("ping"), fake.client.call("ping")];
    fake.client.streamClosed();
    for (const call of calls) {
      expect(await failure(call)).toEqual({ kind: "ended", end: { kind: "closed" } });
    }
    expect(fake.closed()).toBe(0);
    expect(await fake.client.ended).toEqual({ kind: "closed" });
  });

  test("a bye ends the connection with its reason, even one this side does not know", async () => {
    const fake = setup();
    fake.client.open();
    fake.sendBytes(concat(preamble, encodeMessage(serverHello())));
    const call = fake.client.call("ping");
    fake.send({ type: "bye", reason: "moving.house", message: "Gone" });
    const end = { kind: "bye", bye: { type: "bye", reason: "moving.house", message: "Gone" } };
    expect(await failure(call)).toEqual({ kind: "ended", end });
    expect(fake.closed()).toBe(1);
  });

  test("a message before the server's hello, or a second hello, is a protocol error", async () => {
    const early = setup();
    early.client.open();
    early.sendBytes(concat(preamble, encodeMessage({ type: "reply", id: 1, result: {} })));
    expect(early.client.end).toEqual({
      kind: "protocol_error",
      problem: "a reply message came before the server's hello",
    });
    expect(early.received.at(-1)).toMatchObject({ type: "bye", reason: "protocol_error" });
    expect(await failure(early.client.ready)).toMatchObject({ kind: "ended" });

    const twice = setup();
    twice.client.open();
    twice.sendBytes(concat(preamble, encodeMessage(serverHello()), encodeMessage(serverHello())));
    expect(twice.client.end).toEqual({
      kind: "protocol_error",
      problem: "the server sent a second hello",
    });
  });

  test("a stream without the preamble is closed without a bye", () => {
    const fake = setup();
    fake.client.open();
    fake.send(serverHello());
    expect(fake.client.end?.kind).toBe("protocol_error");
    expect(fake.received.map((message) => message.type)).toEqual(["hello"]);
    expect(fake.closed()).toBe(1);
  });

  test("bytes split anywhere read the same", async () => {
    const stream = concat(
      preamble,
      encodeMessage(serverHello()),
      encodeMessage({ type: "reply", id: 1, result: {} }),
    );
    for (let offset = 0; offset <= stream.length; offset++) {
      const fake = setup();
      fake.client.open();
      const call = fake.client.call("ping");
      fake.sendBytes(stream.subarray(0, offset));
      fake.sendBytes(stream.subarray(offset));
      expect(await call).toEqual({});
    }
  });
});

describe("event table", () => {
  const epoch = "q8Jm3vX2bN5tR7wY9zA1cQ";
  const machine = (name: unknown) => ({ kind: "machine", id: "m1", seq: 4, data: { name } });

  function opened() {
    const fake = setup();
    fake.client.open();
    fake.sendBytes(concat(preamble, encodeMessage(serverHello())));
    return fake;
  }

  test("it reports a valid directory.changed, with unknown fields and kinds left out", async () => {
    const fake = opened();
    await fake.client.ready;
    fake.send(
      ...eventExamples["directory.changed"].map(
        (data) => ({ type: "event", name: "directory.changed", data }) as Message,
      ),
      {
        type: "event",
        name: "directory.changed",
        data: {
          epoch,
          previous: 4,
          seq: 6,
          later: true,
          entities: [
            { ...machine("renamed"), seq: 6, data: { name: "renamed", os: "linux" } },
            { kind: "worktree", id: "w1", seq: 5, data: { path: "/src" } },
          ],
        },
      },
    );
    expect(fake.events).toEqual([
      ...eventExamples["directory.changed"].map((data) => ({ name: "directory.changed", data })),
      {
        name: "directory.changed",
        data: {
          epoch,
          previous: 4,
          seq: 6,
          entities: [{ kind: "machine", id: "m1", seq: 6, data: { name: "renamed" } }],
        },
      },
    ]);
    expect(fake.client.end).toBeUndefined();
  });

  test("it reports a valid timeline.changed, with an unknown item kept as an unknown item", async () => {
    const fake = opened();
    await fake.client.ready;
    const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
    const time = 1765451100000;
    fake.send(
      ...eventExamples["timeline.changed"].map(
        (data) => ({ type: "event", name: "timeline.changed", data }) as Message,
      ),
      {
        type: "event",
        name: "timeline.changed",
        data: {
          session,
          epoch,
          previous: 7,
          seq: 9,
          delta: "ignored",
          items: [
            { id: "a", seq: 2, rev: 8, time, kind: "user", text: "Hi", later: 1 },
            { id: "b", seq: 9, rev: 9, time, kind: "approval", question: "Deploy?" },
          ],
        },
      },
    );
    expect(fake.events).toEqual([
      ...eventExamples["timeline.changed"].map((data) => ({ name: "timeline.changed", data })),
      {
        name: "timeline.changed",
        data: {
          session,
          epoch,
          previous: 7,
          seq: 9,
          items: [
            { id: "a", seq: 2, rev: 8, time, kind: "user", text: "Hi" },
            { id: "b", seq: 9, rev: 9, time, kind: "unknown" },
          ],
        },
      },
    ]);
    expect(fake.client.end).toBeUndefined();
  });

  test("a timeline.changed it cannot read is dropped and reported as unreadable, and the connection stays", async () => {
    const data = { session: "s", epoch, previous: 2, seq: 2, items: [] };
    const fake = opened();
    const call = fake.client.call("ping");
    fake.send(
      { type: "event", name: "timeline.changed", data },
      { type: "reply", id: 1, result: {} },
    );
    expect(await call).toEqual({});
    expect(fake.client.end).toBeUndefined();
    expect(fake.closed()).toBe(0);
    expect(fake.events).toEqual([]);
    expect(fake.unreadable).toEqual([
      expect.stringMatching(/^timeline\.changed: a timeline\.changed event is invalid: data/),
    ]);
  });

  test("events that arrive with a reply reach onEvent before the code that awaits the reply runs", async () => {
    const fake = opened();
    await fake.client.ready;
    const seen: string[] = [];
    const subscribed = fake.client.call("directory.subscribe").then((result) => {
      seen.push(`reply at seq ${result.seq}, after ${fake.events.length} event(s)`);
      return result;
    });
    const change = (previous: number) => ({
      type: "event" as const,
      name: "directory.changed",
      data: { epoch, previous, seq: previous + 1, entities: [machine(`name ${previous + 1}`)] },
    });
    fake.send(
      change(3),
      { type: "reply", id: 1, result: { epoch, seq: 4, reset: false, entities: [] } },
      change(4),
    );
    seen.push(`after the chunk: ${fake.events.length} event(s)`);
    const result = await subscribed;
    expect(seen).toEqual(["after the chunk: 2 event(s)", "reply at seq 4, after 2 event(s)"]);
    const held = fake.events.flatMap((event) =>
      event.name === "directory.changed" ? [event.data] : [],
    );
    expect(held.filter((data) => data.seq <= result.seq).map((data) => data.seq)).toEqual([4]);
    expect(held.filter((data) => data.previous === result.seq).map((data) => data.seq)).toEqual([
      5,
    ]);
  });

  test("a directory.changed with an entity it cannot read reports the rest, without that entity", async () => {
    const fake = opened();
    await fake.client.ready;
    fake.send({
      type: "event",
      name: "directory.changed",
      data: { epoch, previous: 3, seq: 4, entities: [machine(""), { ...machine("w"), id: "m2" }] },
    });
    expect(fake.client.end).toBeUndefined();
    expect(fake.unreadable).toEqual([]);
    expect(fake.leftOut).toEqual([1]);
    expect(fake.events).toEqual([
      {
        name: "directory.changed",
        data: { epoch, previous: 3, seq: 4, entities: [{ ...machine("w"), id: "m2" }] },
      },
    ]);
  });

  test("a directory.subscribe result reports the entities of known kinds it cannot read, not those of unknown kinds", async () => {
    const fake = opened();
    await fake.client.ready;
    const subscribed = fake.client.call("directory.subscribe");
    const unknownKind = { kind: "garden", id: "g1", seq: 2, data: {} };
    fake.send({
      type: "reply",
      id: 1,
      result: {
        epoch,
        seq: 4,
        reset: true,
        entities: [
          machine(""),
          unknownKind,
          { ...machine(42), id: "m3" },
          { ...machine("w"), id: "m2" },
        ],
      },
    });
    expect((await subscribed).entities).toEqual([{ ...machine("w"), id: "m2" }]);
    expect(fake.leftOut).toEqual([2]);
    expect(fake.client.end).toBeUndefined();
  });

  test("a directory list it reads whole, or with only unknown kinds left out, reports nothing", async () => {
    const fake = opened();
    await fake.client.ready;
    const subscribed = fake.client.call("directory.subscribe");
    fake.send(
      {
        type: "event",
        name: "directory.changed",
        data: {
          epoch,
          previous: 3,
          seq: 4,
          entities: [{ kind: "garden", id: "g1", seq: 4, data: {} }],
        },
      },
      { type: "reply", id: 1, result: { epoch, seq: 4, reset: true, entities: [machine("w")] } },
    );
    await subscribed;
    expect(fake.leftOut).toEqual([]);
  });

  test("a directory.changed it cannot read is dropped and reported as unreadable, and the connection stays", async () => {
    const data = { epoch, previous: 3, seq: 3, entities: [] };
    const fake = opened();
    const call = fake.client.call("ping");
    fake.send(
      { type: "event", name: "directory.changed", data },
      { type: "reply", id: 1, result: {} },
    );
    expect(await call).toEqual({});
    expect(fake.client.end).toBeUndefined();
    expect(fake.closed()).toBe(0);
    expect(fake.events).toEqual([]);
    expect(fake.unreadable).toEqual([
      expect.stringMatching(/^directory\.changed: a directory\.changed event is invalid: data/),
    ]);
  });
});

test("the start reply limit counts whitespace across reads and applies only to that call", async () => {
  const fake = setup();
  fake.client.open();
  fake.sendBytes(concat(preamble, encodeMessage(serverHello())));
  const redirect = "http://127.0.0.1:1234/mcp/callback";
  const start = fake.client.call("mcp.signInStart", { server: "docs", redirect });
  const ping = fake.client.call("ping");
  const reply = JSON.stringify({
    type: "reply",
    id: 1,
    result: {
      issuer: "https://issuer.example",
      tokenEndpoint: "https://issuer.example/token",
      authorizationUrl: "https://issuer.example/authorize",
      confirmClientSecret: false,
    },
  });
  const bytes = encodeFrame(
    frameKind.message,
    new TextEncoder().encode(reply.padEnd(32769 - frameHeaderLength - 1)),
  );
  fake.sendBytes(bytes.subarray(0, 100));
  fake.sendBytes(
    concat(
      bytes.subarray(100),
      encodeMessage({ type: "reply", id: 2, result: { padding: "x".repeat(32769) } }),
    ),
  );
  expect((await failure(start)).kind).toBe("invalid_result");
  expect(await ping).toEqual({});
});
