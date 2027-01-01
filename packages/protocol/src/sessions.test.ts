import { describe, expect, test } from "vite-plus/test";
import {
  maxAttachmentIdLength,
  maxAttachmentNameLength,
  maxMessageAttachments,
} from "./attachments.ts";
import { entityKinds, maxSessionQueue } from "./directory.ts";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";
import { timelineWords } from "./timeline-find.ts";
import {
  maxMessageLength,
  maxQueueEntryIdLength,
  maxQueueEntryKindLength,
  queueEntrySchema,
  sessionsRenameParamsSchema,
  sessionsSnoozeParamsSchema,
  sessionsQueueResultSchema,
  sessionsUnqueueParamsSchema,
  sessionsSendQueuedParamsSchema,
  sessionsSendParamsSchema,
  sessionsSetModelParamsSchema,
  startComparisonSchema,
  comparisonResultSchema,
  sessionsStartParamsSchema,
  timelineFindParamsSchema,
  timelineFindResultSchema,
} from "./sessions.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
test("Copilot session choices preserve omission and an explicit reset, and refuse a file path", () => {
  const start = {
    project: "p",
    agent: "copilot",
    model: "two",
    contextTier: "large",
    copilotAgent: "a".repeat(64),
  };
  expect(sessionsStartParamsSchema.parse(start)).toEqual(start);
  expect(sessionsStartParamsSchema.safeParse({ ...start, copilotAgent: "/agent.md" }).success).toBe(
    false,
  );
  const change = { session, model: "two", thinkingLevel: "low" };
  expect(sessionsSetModelParamsSchema.parse(change)).toEqual(change);
  expect(sessionsSetModelParamsSchema.parse({ ...change, contextTier: null })).toHaveProperty(
    "contextTier",
    null,
  );
  expect(sessionsSetModelParamsSchema.safeParse({ ...change, contextTier: "bad id" }).success).toBe(
    false,
  );
});

test("timeline.find keeps underscores within names and removes emphasis around them", () => {
  const text = "_Set_ MAX_RETRY_COUNT in __my_app_config.ts__ and 漢_字_名.";
  const shown = ["Set MAX_RETRY_COUNT in my_app_config.ts and 漢_字_名."];
  for (const kind of ["agent", "thinking"]) expect(timelineWords({ kind, text })).toEqual(shown);
  expect(
    timelineWords({
      kind: "request",
      details: { kind: "question", questions: [{ text, header: null }] },
    }),
  ).toEqual(shown);
});

test("timeline.find joins soft wraps only inside Markdown paragraphs", () => {
  const text =
    "A line\nwrapped here\r\n  again\n\n## Title\nNext  \nline\n- one\n- two\n~~~\na\nb\n~~~";
  expect(timelineWords({ kind: "agent", text })).toEqual([
    "A line wrapped here again\n\nTitle\nNext  \nline\none\ntwo\n\na\nb\n",
  ]);
  expect(timelineWords({ kind: "user", text })).toEqual([text]);
});

test("timeline.find joins wrapped lines within each list item and quote paragraph", () => {
  const text =
    "- item one\n  wrapped here\n- next\n10. step ten\n    continued\n11. end\n" +
    "> quote a\n> quote b\n>\n> another  \n> line\n\n~~~\n> raw\n- code\n~~~";
  expect(timelineWords({ kind: "agent", text })).toEqual([
    "item one wrapped here\nnext\nstep ten continued\nend\nquote a quote b\n\nanother  \nline\n\n\n> raw\n- code\n",
  ]);
});

test("timeline.find accepts literal queries and bounded pages of positive counts", () => {
  const valid = { session, query: "🐋".repeat(200), before: 1 };
  expect(timelineFindParamsSchema.parse(valid)).toEqual(valid);
  for (const change of [
    { session: "" },
    { query: "  " },
    { query: valid.query + "!" },
    { before: 0 },
  ])
    expect(timelineFindParamsSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  const hit = { item: "a", seq: 1, rev: 2, count: 2 };
  expect(timelineFindResultSchema.parse({ matches: [hit] })).toEqual({ matches: [hit] });
  expect(timelineFindResultSchema.safeParse({ matches: Array(51).fill(hit) }).success).toBe(false);
  for (const change of [{ item: "" }, { seq: 0 }, { rev: 0 }, { count: 0 }])
    expect(timelineFindResultSchema.safeParse({ matches: [{ ...hit, ...change }] }).success).toBe(
      false,
    );
});

test("an empty expected title guards the first rename", () => {
  const params = { session, title: "Mine", expected: "" };
  expect(sessionsRenameParamsSchema.parse(params)).toEqual(params);
});

test("archive Undo requires the session to have no snooze", () => {
  const params = { session, until: 42, expected: null };
  expect(sessionsSnoozeParamsSchema.parse(params)).toEqual(params);
});

const entry = { id: "e1", kind: "follow-up", text: "Then run the suite", at: 1765451101000 };

describe("sessions.send delivery", () => {
  test("a quote carries a bounded place apart from the text", () => {
    const link = { item: "a", seq: 1, start: 0, end: 3 };
    const sent = { session, text: "> A\n\nWhy?", quotes: [link] };
    expect(sessionsSendParamsSchema.parse(sent)).toEqual(sent);
    for (const quotes of [
      [{ ...link, seq: -1 }],
      [{ ...link, item: "" }],
      Array.from({ length: 65 }, () => link),
    ])
      expect(sessionsSendParamsSchema.safeParse({ ...sent, quotes }).success).toBe(false);
  });
  test("is optional, and has no default", () => {
    expect(sessionsSendParamsSchema.parse({ session, text: "x" })).toEqual({ session, text: "x" });
  });
});

describe("queue entries", () => {
  test("Remove and Send now distinguish an older client from one that saw revision zero", () => {
    const original = { session, entry: entry.id };
    for (const schema of [sessionsUnqueueParamsSchema, sessionsSendQueuedParamsSchema]) {
      expect(schema.parse(original)).toEqual(original);
      expect(schema.parse({ ...original, revision: 0 })).toEqual({ ...original, revision: 0 });
      expect(schema.safeParse({ ...original, revision: -1 }).success).toBe(false);
    }
  });

  test("the queue keeps an explicit hold and accepts entries from before holds", () => {
    expect(queueEntrySchema.parse(entry)).toEqual(entry);
    expect(queueEntrySchema.parse({ ...entry, held: true })).toEqual({ ...entry, held: true });
  });
  test("an agent's entry names the sending session, without its permission ceiling or hops", () => {
    const from = { session: "🐋".repeat(200) };
    expect(
      queueEntrySchema.parse({ ...entry, from: { ...from, ceiling: "auto", hops: 2 } }),
    ).toEqual({ ...entry, from });
    for (const bad of [null, {}, { session: "" }, { session: from.session + "x" }]) {
      expect(queueEntrySchema.safeParse({ ...entry, from: bad }).success).toBe(false);
    }
    expect(
      sessionsSendParamsSchema.parse({ session, text: "Hello", from, hops: 1, ceiling: "auto" }),
    ).toEqual({ session, text: "Hello" });
  });

  test("an unknown kind parses, and the entry is kept", () => {
    expect(queueEntrySchema.parse({ ...entry, kind: "reminder" })).toEqual({
      ...entry,
      kind: "reminder",
    });
  });

  test("unknown fields of an entry and of the result are dropped", () => {
    expect(
      sessionsQueueResultSchema.parse({ entries: [{ ...entry, tags: [] }], version: 3 }),
    ).toEqual({ entries: [entry] });
  });

  test("the largest result, as a reply, fits in one frame", () => {
    const largest = {
      entries: Array.from({ length: maxSessionQueue }, (_, index) => ({
        id: String(index).padStart(maxQueueEntryIdLength, "a"),
        kind: "\u0001".repeat(maxQueueEntryKindLength),
        text: "\u0001".repeat(maxMessageLength),
        at: Number.MAX_SAFE_INTEGER,
        revision: Number.MAX_SAFE_INTEGER,
        held: true,
        reused: Array.from({ length: maxMessageAttachments }, (_, i) =>
          String(i).padStart(maxAttachmentIdLength, "a"),
        ),
        from: { session: "\u0001".repeat(200) },
        attachments: Array.from({ length: maxMessageAttachments }, (_, number) => ({
          id: String(number).padStart(maxAttachmentIdLength, "a"),
          kind: "image",
          name: "\u0001".repeat(maxAttachmentNameLength),
          size: Number.MAX_SAFE_INTEGER,
          mediaType: "image/webp",
        })),
      })),
    };
    expect(sessionsQueueResultSchema.parse(largest)).toEqual(largest);
    expect(largest.entries).toHaveLength(20);
    expect(largest.entries[0]?.text).toHaveLength(100_000);
    expect(largest.entries[0]?.id).toHaveLength(64);
    expect(largest.entries[0]?.kind).toHaveLength(64);
    const frame = encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result: largest });
    expect(frame.length).toBeLessThanOrEqual(maxFrameLength + 4);
  });
});

describe("the session's queue field", () => {
  const data = {
    project: "p",
    agent: "fake",
    title: "",
    state: "idle",
    created: 1,
    lastActivity: 1,
    request: null,
  };

  test("comparison membership preserves the original model independently of the current one", () => {
    const comparison = { id: session, agent: "fake", model: "small" };
    expect(
      entityKinds.session.data.parse({ ...data, comparison, model: "large" }).comparison,
    ).toEqual(comparison);
    expect(
      entityKinds.session.data.safeParse({ ...data, comparison: { ...comparison, id: "bad" } })
        .success,
    ).toBe(false);
  });
  test("a session with a queue keeps count and version, and drops unknown fields", () => {
    const parsed = entityKinds.session.data.parse({
      ...data,
      queue: { count: 2, version: 7, oldest: 1 },
    });
    expect(parsed.queue).toEqual({ count: 2, version: 7 });
  });
});

describe("sessions.start with a model", () => {
  const start = { project: "p", agent: "fake" };

  test("takes an optional model and thinking level", () => {
    expect(sessionsStartParamsSchema.parse(start)).toEqual(start);
    const chosen = { ...start, model: "fake-large", thinkingLevel: "high" };
    expect(sessionsStartParamsSchema.parse(chosen)).toEqual(chosen);
  });
});

describe("sessions.start from a forge item", () => {
  const start = { project: "p", agent: "fake" };

  test("keeps a pull source separate from a worktree override", () => {
    const source = {
      owner: "acme",
      name: "widget",
      remote: "upstream",
      branch: "topic",
      base: "release",
    };
    const request = {
      ...start,
      from: { kind: "pullRequest", number: 42, source },
      worktree: { base: { kind: "remote", remote: "origin", branch: "main" } },
    };
    expect(sessionsStartParamsSchema.parse(request)).toEqual(request);
    expect(
      sessionsStartParamsSchema.safeParse({ ...request, from: { ...request.from, kind: "issue" } })
        .success,
    ).toBe(false);
  });

  test("takes an issue or pull request number", () => {
    for (const kind of ["issue", "pullRequest"]) {
      const from = { ...start, from: { kind, number: 2 ** 31 - 1 } };
      expect(sessionsStartParamsSchema.parse(from)).toEqual(from);
    }
    for (const from of [
      { kind: "run", number: 1 },
      { kind: "issue", number: 0 },
      { kind: "issue", number: 2 ** 31 },
      { kind: "issue" },
    ])
      expect(sessionsStartParamsSchema.safeParse({ ...start, from }).success).toBe(false);
  });
});

describe("sessions.setModel", () => {
  const params = (fields: Record<string, unknown>) =>
    sessionsSetModelParamsSchema.safeParse({
      session,
      model: null,
      thinkingLevel: null,
      ...fields,
    });

  test("a level with a null model fails", () => {
    const result = params({ thinkingLevel: "low" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["thinkingLevel"]);
  });

  test("both fields are required", () => {
    expect(sessionsSetModelParamsSchema.safeParse({ session, model: "m" }).success).toBe(false);
    expect(sessionsSetModelParamsSchema.safeParse({ session, thinkingLevel: null }).success).toBe(
      false,
    );
  });
});

test("comparison requires two to four distinct pairs, a base and ordinary message text", () => {
  const a = { agent: "fake", model: "small" },
    b = { agent: "other", model: "small" };
  const request = {
    key: session,
    project: "p",
    base: { kind: "current" },
    text: "try",
    choices: [a, b],
  };
  expect(startComparisonSchema.parse(request)).toEqual(request);
  for (const change of [
    { text: " " },
    { text: "x".repeat(maxMessageLength + 1) },
    { base: null },
    { key: "bad" },
    { choices: [a] },
    { choices: [a, { ...a, fast: true }] },
    { choices: [a, { ...b, model: "" }] },
    { choices: [1, 2, 3, 4, 5].map((i) => ({ ...a, model: String(i) })) },
  ])
    expect(startComparisonSchema.safeParse({ ...request, ...change }).success).toBe(false);
  const error = { code: "failed", message: "Try again" };
  const results = [
    { state: "started", session },
    { state: "not-started", error },
    { state: "not-sent", session, error },
  ];
  expect(comparisonResultSchema.parse({ results })).toEqual({ results });
  expect(
    comparisonResultSchema.safeParse({ results: [...results, { state: "not-sent", error }] })
      .success,
  ).toBe(false);
});
