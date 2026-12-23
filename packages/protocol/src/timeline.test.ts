import { describe, expect, test } from "vite-plus/test";
import { agentIdSchema, entityKinds, entityListSchema, sessionStateSchema } from "./directory.ts";
import { itemExamples, methodExamples, unknownItemExamples } from "./examples.ts";
import { methods } from "./methods.ts";
import {
  maxMessageLength,
  sessionsAnswerParamsSchema,
  sessionsAnswerResultSchema,
  sessionsSendParamsSchema,
  sessionsStartParamsSchema,
  sessionsStartResultSchema,
  sessionsStopParamsSchema,
  timelineFetchParamsSchema,
  timelineFetchResultSchema,
} from "./sessions.ts";
import {
  fileChangeSchema,
  itemContentSchema,
  maxNoticeLength,
  requestDetailsSchema,
  requestIdSchema,
  requestItemSchema,
  timelineItemSchema,
  toolSchema,
  type KnownItem,
} from "./timeline.ts";

const id = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const envelope = { id: "item-1", seq: 1, rev: 1, time: 1765451100000 };
const read = (item: unknown) => timelineItemSchema.parse(item);

describe("item examples", () => {
  test("every example parses to itself", () => {
    for (const item of itemExamples) expect(read(item)).toEqual(item);
  });

  test("they cover every item kind and every tool kind", () => {
    const items = itemExamples as KnownItem[];
    expect(new Set(items.map((item) => item.kind))).toEqual(
      new Set(
        itemContentSchema.options.map(
          (option) => ("shape" in option ? option.shape : option.in.shape).kind.value,
        ),
      ),
    );
    const tools = items.flatMap((item) => (item.kind === "tool" ? [item.tool.kind] : []));
    expect(new Set(tools)).toEqual(
      new Set(toolSchema.options.map((option) => option.shape.kind.value)),
    );
  });

  test("they include a truncated output, linesOmitted, changesOmitted and a failed turn end", () => {
    const items = itemExamples as KnownItem[];
    const tools = items.flatMap((item) => (item.kind === "tool" ? [item.tool] : []));
    expect(tools.some((tool) => "outputTruncated" in tool && tool.outputTruncated)).toBe(true);
    const edits = tools.flatMap((tool) => (tool.kind === "edit" ? [tool] : []));
    expect(edits.some((edit) => edit.changes.some((change) => change.linesOmitted > 0))).toBe(true);
    expect(edits.some((edit) => edit.changesOmitted > 0)).toBe(true);
    expect(items).toContainEqual(
      expect.objectContaining({ kind: "turn-end", outcome: "failed", error: expect.any(String) }),
    );
  });

  test("timeline.fetch's examples hold items of every kind", () => {
    expect(methodExamples["timeline.fetch"].result).toContainEqual({
      items: itemExamples,
      older: false,
    });
  });
});

describe("unknown items", () => {
  test("each example is read as an unknown item, by its id, seq, rev and time", () => {
    expect(unknownItemExamples.length).toBeGreaterThan(0);
    for (const { item, read: expected } of unknownItemExamples)
      expect(read(item)).toEqual(expected);
  });

  test("an item of an unknown kind is an unknown item", () => {
    expect(read({ ...envelope, kind: "picture", url: "x" })).toEqual({
      ...envelope,
      kind: "unknown",
    });
  });

  test("an item with an unknown tool status is an unknown item", () => {
    const tool = { kind: "read", path: "a", lines: null };
    expect(read({ ...envelope, kind: "tool", tool, status: "skipped", duration: null })).toEqual({
      ...envelope,
      kind: "unknown",
    });
    expect(read({ ...envelope, kind: "tool", tool, status: "done", duration: 1 })).toMatchObject({
      kind: "tool",
    });
    expect(
      read({ ...envelope, kind: "tool", tool, status: "declined", duration: 0 }),
    ).toMatchObject({ kind: "tool", status: "declined" });
  });

  test("a request item with an unknown outcome is an unknown item", () => {
    const item = itemExamples.find(
      (example) => (example as KnownItem).kind === "request",
    ) as KnownItem;
    expect(read({ ...item, outcome: "expired" })).toEqual({
      id: item.id,
      seq: item.seq,
      rev: item.rev,
      time: item.time,
      kind: "unknown",
    });
    expect(read(item)).toEqual(item);
  });

  test("an item whose fields do not match its kind is an unknown item", () => {
    expect(read({ ...envelope, kind: "agent", text: 42 })).toEqual({
      ...envelope,
      kind: "unknown",
    });
    expect(read({ ...envelope, kind: "user" })).toEqual({ ...envelope, kind: "unknown" });
  });

  test("a page with an unknown item still parses, and keeps it in place", () => {
    const result = timelineFetchResultSchema.parse({
      items: [itemExamples[0], { ...envelope, seq: 2, rev: 2, kind: "picture" }],
      older: false,
    });
    expect(result.items.map((item) => item.kind)).toEqual(["user", "unknown"]);
  });

  test("only a failed turn end can say that no one is signed in", () => {
    const end = { ...envelope, kind: "turn-end", signedOut: { words: null } };
    expect(read({ ...end, outcome: "failed", error: "Sign in." })).toMatchObject(end);
    expect(read({ ...end, outcome: "stopped" })).toEqual({ ...envelope, kind: "unknown" });
  });

  test("only a failed turn end can say that the project is not trusted", () => {
    const end = { ...envelope, kind: "turn-end", untrusted: true };
    expect(read({ ...end, outcome: "failed", error: "Trust it." })).toMatchObject(end);
    expect(read({ ...end, outcome: "stopped" })).toEqual({ ...envelope, kind: "unknown" });
  });

  test("an item whose id, seq, rev or time is wrong fails", () => {
    for (const broken of [
      { ...envelope, id: "", kind: "user", text: "a" },
      { ...envelope, id: "i".repeat(101), kind: "user", text: "a" },
      { ...envelope, seq: -1, kind: "user", text: "a" },
      { ...envelope, rev: "2", kind: "user", text: "a" },
      { ...envelope, time: 1.5, kind: "user", text: "a" },
      { ...envelope, kind: 3, text: "a" },
    ]) {
      expect(timelineItemSchema.safeParse(broken).success, JSON.stringify(broken)).toBe(false);
    }
  });
});

describe("the notice item", () => {
  const notice = (text: string) => ({ ...envelope, kind: "notice", text });

  test("its text has 1 to 4,000 characters, counted as code points", () => {
    expect(maxNoticeLength).toBe(4000);
    expect(timelineItemSchema.parse(notice("🐋".repeat(4000)))).toEqual(notice("🐋".repeat(4000)));
    expect(itemContentSchema.safeParse(notice("🐋".repeat(4001))).success).toBe(false);
    expect(itemContentSchema.safeParse(notice("")).success).toBe(false);
  });

  test("a notice whose text is empty or too long is read as an unknown item", () => {
    for (const text of ["", "a".repeat(4001)])
      expect(read(notice(text))).toEqual({ ...envelope, kind: "unknown" });
  });

  test("the examples include one", () => {
    expect(itemExamples).toContainEqual(expect.objectContaining({ kind: "notice" }));
  });
});

describe("rejected combinations", () => {
  const content = (value: unknown) => itemContentSchema.safeParse(value).success;

  test("an error only on a failed turn end, and always on one", () => {
    expect(content({ kind: "turn-end", outcome: "failed", error: "Broke" })).toBe(true);
    expect(content({ kind: "turn-end", outcome: "failed" })).toBe(false);
    expect(content({ kind: "turn-end", outcome: "stopped", error: "Broke" })).toBe(false);
    expect(content({ kind: "turn-end", outcome: "interrupted", error: "" })).toBe(false);
    expect(content({ kind: "turn-end", outcome: "stopped" })).toBe(true);
  });

  test("oldPath only on a rename, and always on one", () => {
    const change = { path: "b", binary: false, hunks: [], linesOmitted: 0 };
    expect(fileChangeSchema.safeParse({ ...change, change: "renamed", oldPath: "a" }).success).toBe(
      true,
    );
    expect(fileChangeSchema.safeParse({ ...change, change: "renamed" }).success).toBe(false);
    expect(fileChangeSchema.safeParse({ ...change, change: "added", oldPath: "a" }).success).toBe(
      false,
    );
  });

  test("hunks only on a change that is not binary, and always on one", () => {
    const change = { change: "modified", path: "a", linesOmitted: 0 };
    expect(fileChangeSchema.safeParse({ ...change, binary: true }).success).toBe(true);
    expect(fileChangeSchema.safeParse({ ...change, binary: true, hunks: [] }).success).toBe(false);
    expect(fileChangeSchema.safeParse({ ...change, binary: false }).success).toBe(false);
  });

  test("an edit has at least one change", () => {
    expect(toolSchema.safeParse({ kind: "edit", changes: [], changesOmitted: 0 }).success).toBe(
      false,
    );
  });

  test("every listed field is present", () => {
    expect(
      content({ kind: "agent", author: "A", text: "t", streaming: false }),
      "model is listed",
    ).toBe(false);
    expect(
      toolSchema.safeParse({ kind: "command", command: "ls", output: null, exitCode: 0 }).success,
      "outputTruncated is listed",
    ).toBe(false);
  });
});

describe("unknown fields", () => {
  test("are dropped from an item, its tool, its changes, hunks and lines", () => {
    const item = itemExamples.find(
      (example) =>
        (example as KnownItem).kind === "tool" && JSON.stringify(example).includes("edit"),
    ) as KnownItem & { kind: "tool" };
    if (item.tool.kind !== "edit") throw new Error("expected an edit");
    const change = item.tool.changes[1];
    const hunk = change?.hunks?.[0];
    const withExtras = {
      ...item,
      extra: 1,
      tool: {
        ...item.tool,
        extra: 2,
        changes: [
          {
            ...change,
            extra: 3,
            hunks: [{ ...hunk, extra: 4, lines: hunk?.lines.map((line) => ({ ...line, x: 5 })) }],
          },
        ],
      },
    };
    expect(read(withExtras)).toEqual({
      ...item,
      tool: { ...item.tool, changes: [{ ...change, hunks: [hunk] }] },
    });
  });
});

describe("session state", () => {
  test("every known state is read as itself", () => {
    for (const state of ["idle", "working", "needs-you", "done", "stopped", "error"]) {
      expect(sessionStateSchema.parse(state)).toBe(state);
    }
  });

  test("a state this version does not know is read as idle", () => {
    expect(sessionStateSchema.parse("waiting")).toBe("idle");
    const [session] = entityListSchema.parse([
      {
        kind: "session",
        id,
        seq: 4,
        data: {
          project: "p",
          agent: "fake",
          title: "",
          state: "needs-approval",
          created: 1,
          lastActivity: 2,
        },
      },
    ]);
    expect(session?.data).toMatchObject({ state: "idle" });
  });

  test("the session kind's data drops unknown fields", () => {
    const data = {
      project: "p",
      agent: "fake",
      title: "",
      state: "done",
      created: 1,
      lastActivity: 2,
    };
    expect(entityKinds.session.data.parse({ ...data, pinned: true })).toEqual(data);
  });
});

describe("params", () => {
  test("an agent id is a lowercase ASCII word of 1 to 64 characters", () => {
    for (const agent of ["fake", "a", "codex2", "a".repeat(64)]) {
      expect(agentIdSchema.safeParse(agent).success, agent).toBe(true);
    }
    for (const agent of ["", "Fake", "2fa", "fake-agent", "fake agent", "é", "a".repeat(65), 7]) {
      expect(agentIdSchema.safeParse(agent).success, String(agent)).toBe(false);
    }
  });

  test("sessions.start takes a project and an agent", () => {
    expect(sessionsStartParamsSchema.safeParse({ project: id, agent: "fake" }).success).toBe(true);
    expect(sessionsStartParamsSchema.safeParse({ project: id }).success).toBe(false);
    expect(sessionsStartParamsSchema.safeParse({ project: "", agent: "fake" }).success).toBe(false);
    expect(sessionsStartParamsSchema.safeParse({ project: id, agent: "Fake" }).success).toBe(false);
  });

  test("sessions.send takes 1 to 100,000 characters that are not only white space", () => {
    const send = (text: unknown) =>
      sessionsSendParamsSchema.safeParse({ session: id, text }).success;
    expect(send("a")).toBe(true);
    expect(send(" default ")).toBe(true);
    expect(send("a".repeat(maxMessageLength))).toBe(true);
    expect(send("🐋".repeat(maxMessageLength))).toBe(true);
    expect(send("a".repeat(maxMessageLength + 1))).toBe(false);
    expect(send("🐋".repeat(maxMessageLength + 1))).toBe(false);
    expect(send("")).toBe(false);
    expect(send("   ")).toBe(false);
    expect(send(" \n\t  ")).toBe(false);
    expect(send(42)).toBe(false);
    expect(sessionsSendParamsSchema.safeParse({ text: "a" }).success).toBe(false);
  });

  test("sessions.stop takes a session", () => {
    expect(sessionsStopParamsSchema.safeParse({ session: id }).success).toBe(true);
    expect(sessionsStopParamsSchema.safeParse({}).success).toBe(false);
  });

  test("timeline.fetch takes a session and an optional before of 1 or more", () => {
    const fetch = (before: unknown) =>
      timelineFetchParamsSchema.safeParse({ session: id, before }).success;
    expect(fetch(undefined)).toBe(true);
    expect(fetch(1)).toBe(true);
    expect(fetch(Number.MAX_SAFE_INTEGER)).toBe(true);
    for (const before of [0, -1, 1.5, "3", 2 ** 53, null]) {
      expect(fetch(before), String(before)).toBe(false);
    }
  });

  test("unknown params are dropped", () => {
    expect(timelineFetchParamsSchema.parse({ session: id, after: 3 })).toEqual({ session: id });
    expect(sessionsStartResultSchema.parse(methodExamples["sessions.start"].result[0])).toEqual(
      methodExamples["sessions.start"].result[0],
    );
  });

  test("the method table holds the session methods", () => {
    expect(methods["sessions.start"].params).toBe(sessionsStartParamsSchema);
    expect(methods["sessions.send"].params).toBe(sessionsSendParamsSchema);
    expect(methods["sessions.stop"].params).toBe(sessionsStopParamsSchema);
    expect(methods["timeline.fetch"].params).toBe(timelineFetchParamsSchema);
    expect(methods["sessions.answer"].params).toBe(sessionsAnswerParamsSchema);
    expect(methods["sessions.answer"].result).toBe(sessionsAnswerResultSchema);
  });
});

const requestId = "7c1e5b3a-4d2f-4e8a-9b6c-0a1b2c3d4e5f";
const choice = (id: string, allows: boolean, label = id) => ({ id, label, allows });
const approval = (fields: Record<string, unknown> = {}) => ({
  kind: "approval",
  title: "Run a command",
  reason: null,
  subject: { kind: "command", command: "ls" },
  choices: [choice("yes", true), choice("no", false)],
  ...fields,
});
const question = (fields: Record<string, unknown> = {}) => ({
  text: "Which one?",
  header: null,
  options: [
    { label: "a", description: null },
    { label: "b", description: null },
  ],
  multiple: false,
  written: false,
  ...fields,
});
const questions = (...list: unknown[]) => ({ kind: "question", questions: list });
const requestItem = (fields: Record<string, unknown>) => ({
  kind: "request",
  request: requestId,
  details: approval(),
  outcome: "open",
  ...fields,
});
const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("request examples", () => {
  const requests = (itemExamples as KnownItem[]).flatMap((item) =>
    item.kind === "request" ? [item] : [],
  );

  test("they cover a trust request open, answered each way and cancelled", () => {
    const trust = requests.filter((item) => item.details.kind === "trust");
    expect(trust.map((item) => [item.outcome, item.trusted])).toEqual(
      expect.arrayContaining([
        ["open", undefined],
        ["answered", true],
        ["answered", false],
        ["cancelled", undefined],
      ]),
    );
  });

  test("they cover a secret request open, answered, dismissed and cancelled, with and without a reason", () => {
    const secrets = requests.filter((item) => item.details.kind === "secret");
    expect(secrets.map((item) => item.outcome).sort((a, b) => a.localeCompare(b))).toEqual([
      "answered",
      "cancelled",
      "dismissed",
      "open",
    ]);
    expect(
      secrets.some((item) => item.details.kind === "secret" && item.details.reason === null),
    ).toBe(true);
    expect(
      secrets.some((item) => item.details.kind === "secret" && item.details.reason !== null),
    ).toBe(true);
  });

  test("they cover each kind with each outcome, and each subject of an approval", () => {
    const seen = (kind: string, outcome: string) =>
      requests.some((item) => item.details.kind === kind && item.outcome === outcome);
    for (const outcome of ["open", "answered", "cancelled"])
      expect(seen("approval", outcome)).toBe(true);
    for (const outcome of ["open", "answered", "dismissed", "cancelled"]) {
      expect(seen("question", outcome), outcome).toBe(true);
    }
    const subjects = requests.flatMap((item) =>
      item.details.kind === "approval" ? [item.details.subject.kind] : [],
    );
    expect(new Set(subjects)).toEqual(new Set(["command", "edit", "tool"]));
    expect(requests.some((item) => item.choice?.allows === false)).toBe(true);
    expect(requests.some((item) => item.details.kind === "question" && item.answeredBy)).toBe(true);
    expect(requests.some((item) => item.answers?.some((answer) => answer.written !== null))).toBe(
      true,
    );
  });

  test("a declined tool is among the items", () => {
    expect(itemExamples).toContainEqual(
      expect.objectContaining({ kind: "tool", status: "declined" }),
    );
  });
});

describe("the request item", () => {
  const answeredApproval = { outcome: "answered", choice: { label: "Yes", allows: true } };
  const answeredQuestion = (answers: unknown) => ({
    details: questions(question(), question()),
    outcome: "answered",
    answers,
  });
  const noChosen = { chosen: [], written: null };
  const answeredQuestionWithTrusted = () =>
    requestItem({ ...answeredQuestion([noChosen, noChosen]), trusted: true });

  test("only answered and dismissed questions may name the session that answered", () => {
    const answeredBy = { session: "🐋".repeat(200) };
    const dismissed = { details: questions(question()), outcome: "dismissed" };
    for (const fields of [answeredQuestion([noChosen, noChosen]), dismissed]) {
      const item = requestItem({ ...fields, answeredBy });
      expect(requestItemSchema.parse(item)).toEqual(item);
      for (const bad of [null, {}, { session: "" }, { session: answeredBy.session + "x" }]) {
        expect(accepts(requestItemSchema, { ...item, answeredBy: bad })).toBe(false);
      }
    }
    for (const fields of [
      { details: questions(question()) },
      { details: questions(question()), outcome: "cancelled" },
      answeredApproval,
      {
        details: { kind: "trust", folder: "/project", why: null },
        outcome: "answered",
        trusted: true,
      },
      { details: { kind: "secret", label: "Token", reason: null }, outcome: "dismissed" },
    ]) {
      expect(accepts(requestItemSchema, requestItem(fields))).toBe(true);
      expect(accepts(requestItemSchema, requestItem({ ...fields, answeredBy }))).toBe(false);
    }
    const answer = { kind: "question", answers: null };
    expect(
      sessionsAnswerParamsSchema.parse({
        session: id,
        request: requestId,
        answer: { ...answer, answeredBy },
        answeredBy,
      }),
    ).toEqual({ session: id, request: requestId, answer });
  });

  test("each valid combination is accepted", () => {
    for (const fields of [
      {},
      answeredApproval,
      { outcome: "cancelled" },
      { details: questions(question()) },
      answeredQuestion([noChosen, noChosen]),
      { details: questions(question()), outcome: "dismissed" },
      { details: questions(question()), outcome: "cancelled" },
    ]) {
      expect(accepts(requestItemSchema, requestItem(fields)), JSON.stringify(fields)).toBe(true);
    }
  });

  describe("a trust request", () => {
    const trust = { kind: "trust", folder: "/home/ada/code/api", why: null };
    const item = (fields: Record<string, unknown>) => requestItem({ details: trust, ...fields });

    test("each valid combination is accepted", () => {
      for (const fields of [
        {},
        { outcome: "answered", trusted: true },
        { outcome: "answered", trusted: false },
        { outcome: "cancelled" },
      ]) {
        expect(accepts(requestItemSchema, item(fields)), JSON.stringify(fields)).toBe(true);
      }
    });

    test("an answered trust request needs trusted", () => {
      expect(accepts(requestItemSchema, item({ outcome: "answered" }))).toBe(false);
    });

    test("trusted only on an answered trust request", () => {
      for (const outcome of ["open", "cancelled"]) {
        expect(accepts(requestItemSchema, item({ outcome, trusted: true })), outcome).toBe(false);
      }
      expect(accepts(requestItemSchema, requestItem({ ...answeredApproval, trusted: true }))).toBe(
        false,
      );
      expect(accepts(requestItemSchema, answeredQuestionWithTrusted())).toBe(false);
    });

    test("a trust request is never dismissed", () => {
      expect(accepts(requestItemSchema, item({ outcome: "dismissed" }))).toBe(false);
    });

    test("an answered trust request carries no choice or answers", () => {
      const given = { outcome: "answered", trusted: true };
      expect(
        accepts(requestItemSchema, item({ ...given, choice: { label: "Yes", allows: true } })),
      ).toBe(false);
      expect(accepts(requestItemSchema, item({ ...given, answers: [] }))).toBe(false);
    });

    test("the folder is 1 to 4,096 characters and why is 1 to 4,000 or null", () => {
      const details = (fields: Record<string, unknown>) =>
        accepts(requestDetailsSchema, { ...trust, ...fields });
      expect(details({ folder: "f".repeat(4096) })).toBe(true);
      expect(details({ folder: "f".repeat(4097) })).toBe(false);
      expect(details({ folder: "" })).toBe(false);
      expect(details({ why: "w".repeat(4000) })).toBe(true);
      expect(details({ why: "w".repeat(4001) })).toBe(false);
      expect(details({ why: "" })).toBe(false);
    });
  });

  describe("a secret request", () => {
    const secret = { kind: "secret", label: "Package registry token", reason: null };
    const item = (fields: Record<string, unknown>) => requestItem({ details: secret, ...fields });

    test("each valid combination is accepted", () => {
      for (const fields of [
        {},
        { outcome: "answered" },
        { outcome: "dismissed" },
        { outcome: "cancelled" },
      ]) {
        expect(accepts(requestItemSchema, item(fields)), JSON.stringify(fields)).toBe(true);
      }
    });

    test("an answered one carries no other field, as an item or in a timeline", () => {
      for (const extra of [
        { value: "not-a-real-token-0000" },
        { answeredBy: { session: id } },
        { foo: 1 },
        { choice: { label: "Yes", allows: true } },
        { answers: [] },
        { trusted: true },
      ]) {
        const fields = { outcome: "answered", ...extra };
        expect(accepts(requestItemSchema, item(fields)), JSON.stringify(extra)).toBe(false);
        expect(read({ ...envelope, ...item(fields) }).kind, JSON.stringify(extra)).toBe("unknown");
      }
      expect(read({ ...envelope, ...item({ outcome: "answered" }) }).kind).toBe("request");
    });

    test("no other outcome carries a field either", () => {
      for (const outcome of ["open", "dismissed", "cancelled"]) {
        expect(accepts(requestItemSchema, item({ outcome, value: "x" })), outcome).toBe(false);
      }
    });

    test("another kind of request still ignores an unknown field, and an output drops it", () => {
      const parsed = requestItemSchema.parse(requestItem({ foo: 1, rev: 9 }));
      expect(parsed).toEqual(requestItem({}));
    });

    test("a dismissed approval or trust request still fails", () => {
      expect(accepts(requestItemSchema, requestItem({ outcome: "dismissed" }))).toBe(false);
      expect(
        accepts(
          requestItemSchema,
          requestItem({
            details: { kind: "trust", folder: "/home/ada/code/api", why: null },
            outcome: "dismissed",
          }),
        ),
      ).toBe(false);
    });

    test("the label is 1 to 100 characters and the reason is 1 to 1,000 or null", () => {
      const details = (fields: Record<string, unknown>) =>
        accepts(requestDetailsSchema, { ...secret, ...fields });
      expect(details({ label: "l".repeat(100) })).toBe(true);
      expect(details({ label: "l".repeat(101) })).toBe(false);
      expect(details({ label: "" })).toBe(false);
      expect(details({ reason: "r".repeat(1000) })).toBe(true);
      expect(details({ reason: "r".repeat(1001) })).toBe(false);
      expect(details({ reason: "" })).toBe(false);
    });
  });

  test("an answered approval needs a choice", () => {
    expect(accepts(requestItemSchema, requestItem({ outcome: "answered" }))).toBe(false);
  });

  test("an answered question needs answers", () => {
    expect(
      accepts(
        requestItemSchema,
        requestItem({ details: questions(question()), outcome: "answered" }),
      ),
    ).toBe(false);
  });

  test("the answers are one per question", () => {
    expect(accepts(requestItemSchema, requestItem(answeredQuestion([noChosen])))).toBe(false);
    expect(
      accepts(requestItemSchema, requestItem(answeredQuestion([noChosen, noChosen, noChosen]))),
    ).toBe(false);
    expect(accepts(requestItemSchema, requestItem(answeredQuestion([])))).toBe(false);
  });

  test("a choice only on an answered approval", () => {
    const given = { choice: { label: "Yes", allows: true } };
    for (const outcome of ["open", "cancelled"]) {
      expect(accepts(requestItemSchema, requestItem({ outcome, ...given })), outcome).toBe(false);
    }
    expect(
      accepts(
        requestItemSchema,
        requestItem({ details: questions(question()), outcome: "dismissed", ...given }),
      ),
    ).toBe(false);
    expect(
      accepts(
        requestItemSchema,
        requestItem({ ...answeredQuestion([noChosen, noChosen]), ...given }),
      ),
    ).toBe(false);
  });

  test("answers only on an answered question", () => {
    const given = { answers: [noChosen] };
    for (const outcome of ["open", "cancelled"]) {
      expect(accepts(requestItemSchema, requestItem({ outcome, ...given })), outcome).toBe(false);
      expect(
        accepts(
          requestItemSchema,
          requestItem({ details: questions(question()), outcome, ...given }),
        ),
        outcome,
      ).toBe(false);
    }
    expect(
      accepts(
        requestItemSchema,
        requestItem({ details: questions(question()), outcome: "dismissed", ...given }),
      ),
    ).toBe(false);
    expect(accepts(requestItemSchema, requestItem({ ...answeredApproval, ...given }))).toBe(false);
  });

  test("an approval is never dismissed", () => {
    expect(accepts(requestItemSchema, requestItem({ outcome: "dismissed" }))).toBe(false);
  });

  test("a request's id is 1 to 64 ASCII letters, digits and hyphens", () => {
    for (const value of ["a", "A-9", "x".repeat(64), requestId]) {
      expect(accepts(requestIdSchema, value), value).toBe(true);
    }
    for (const value of ["", "x".repeat(65), "a b", "a_b", "é", "a.b", "🐋"]) {
      expect(accepts(requestIdSchema, value), value).toBe(false);
    }
    expect(accepts(requestItemSchema, requestItem({ request: "x".repeat(65) }))).toBe(false);
  });

  test("a written answer of 1 to 10,000 characters, or null", () => {
    const written = (text: string | null) =>
      requestItem({
        details: questions(question()),
        outcome: "answered",
        answers: [{ chosen: [], written: text }],
      });
    expect(accepts(requestItemSchema, written("w".repeat(10_000)))).toBe(true);
    expect(accepts(requestItemSchema, written("w".repeat(10_001)))).toBe(false);
    expect(accepts(requestItemSchema, written(""))).toBe(false);
  });
});

describe("approval limits", () => {
  const valid = (fields: Record<string, unknown>) =>
    accepts(requestDetailsSchema, approval(fields));
  const choices = (count: number) =>
    Array.from({ length: count }, (_, index) => choice(`c${index}`, index % 2 === 0));

  test("a title of 1 to 200 characters", () => {
    expect(valid({ title: "t" })).toBe(true);
    expect(valid({ title: "t".repeat(200) })).toBe(true);
    expect(valid({ title: "t".repeat(201) })).toBe(false);
    expect(valid({ title: "" })).toBe(false);
  });

  test("a reason of 1 to 4,000 characters, or null", () => {
    expect(valid({ reason: null })).toBe(true);
    expect(valid({ reason: "r" })).toBe(true);
    expect(valid({ reason: "r".repeat(4000) })).toBe(true);
    expect(valid({ reason: "r".repeat(4001) })).toBe(false);
    expect(valid({ reason: "" })).toBe(false);
  });

  test("2 to 8 choices", () => {
    expect(valid({ choices: choices(1) })).toBe(false);
    expect(valid({ choices: choices(2) })).toBe(true);
    expect(valid({ choices: choices(8) })).toBe(true);
    expect(valid({ choices: choices(9) })).toBe(false);
    expect(valid({ choices: [] })).toBe(false);
  });

  test("a choice's id and label", () => {
    const one = (fields: Record<string, unknown>) => ({
      choices: [{ ...choice("yes", true), ...fields }, choice("no", false)],
    });
    expect(valid(one({ id: "i".repeat(64) }))).toBe(true);
    expect(valid(one({ id: "i".repeat(65) }))).toBe(false);
    expect(valid(one({ id: "" }))).toBe(false);
    expect(valid(one({ label: "l".repeat(100) }))).toBe(true);
    expect(valid(one({ label: "l".repeat(101) }))).toBe(false);
    expect(valid(one({ label: "" }))).toBe(false);
  });

  test("at least one choice allows and one denies", () => {
    expect(valid({ choices: [choice("a", true), choice("b", true)] })).toBe(false);
    expect(valid({ choices: [choice("a", false), choice("b", false)] })).toBe(false);
    expect(valid({ choices: [choice("a", true), choice("b", false), choice("c", true)] })).toBe(
      true,
    );
  });

  test("choice ids are unique", () => {
    expect(valid({ choices: [choice("a", true), choice("a", false)] })).toBe(false);
    expect(valid({ choices: [choice("a", true), choice("b", false), choice("a", false)] })).toBe(
      false,
    );
  });

  test("a tool subject's name is 1 to 200 characters, and its input text or null", () => {
    const tool = (name: string, input: string | null = null) =>
      valid({ subject: { kind: "tool", name, input } });
    expect(tool("n")).toBe(true);
    expect(tool("n".repeat(200), "{}")).toBe(true);
    expect(tool("n".repeat(201))).toBe(false);
    expect(tool("")).toBe(false);
  });

  test("a subject of an unknown kind, or an edit with no changes, fails", () => {
    expect(valid({ subject: { kind: "network", host: "a" } })).toBe(false);
    expect(valid({ subject: { kind: "edit", changes: [], changesOmitted: 0 } })).toBe(false);
  });
});

describe("question limits", () => {
  const valid = (fields: Record<string, unknown>) =>
    accepts(requestDetailsSchema, questions(question(fields)));
  const options = (count: number, description: string | null = null) =>
    Array.from({ length: count }, (_, index) => ({ label: `o${index}`, description }));

  test("1 to 8 questions", () => {
    expect(accepts(requestDetailsSchema, questions())).toBe(false);
    expect(accepts(requestDetailsSchema, questions(question()))).toBe(true);
    expect(accepts(requestDetailsSchema, questions(...Array(8).fill(question())))).toBe(true);
    expect(accepts(requestDetailsSchema, questions(...Array(9).fill(question())))).toBe(false);
  });

  test("text of 1 to 4,000 characters", () => {
    expect(valid({ text: "t" })).toBe(true);
    expect(valid({ text: "t".repeat(4000) })).toBe(true);
    expect(valid({ text: "t".repeat(4001) })).toBe(false);
    expect(valid({ text: "" })).toBe(false);
  });

  test("a header of 1 to 100 characters, or null", () => {
    expect(valid({ header: null })).toBe(true);
    expect(valid({ header: "h".repeat(100) })).toBe(true);
    expect(valid({ header: "h".repeat(101) })).toBe(false);
    expect(valid({ header: "" })).toBe(false);
  });

  test("0 to 16 options", () => {
    expect(valid({ options: options(16) })).toBe(true);
    expect(valid({ options: options(17) })).toBe(false);
    expect(valid({ options: options(1) })).toBe(true);
  });

  test("an option's label is 1 to 200 characters, and its description 1 to 4,000 or null", () => {
    const one = (fields: Record<string, unknown>) => ({
      options: [{ label: "a", description: null, ...fields }],
    });
    expect(valid(one({ label: "l".repeat(200) }))).toBe(true);
    expect(valid(one({ label: "l".repeat(201) }))).toBe(false);
    expect(valid(one({ label: "" }))).toBe(false);
    expect(valid(one({ description: "d" }))).toBe(true);
    expect(valid(one({ description: "d".repeat(4000) }))).toBe(true);
    expect(valid(one({ description: "d".repeat(4001) }))).toBe(false);
    expect(valid(one({ description: "" }))).toBe(false);
  });

  test("option labels are unique within a question, and may repeat between questions", () => {
    const same = [
      { label: "a", description: null },
      { label: "a", description: "other" },
    ];
    expect(valid({ options: same })).toBe(false);
    expect(accepts(requestDetailsSchema, questions(question(), question()))).toBe(true);
  });

  test("a question with no options is written", () => {
    expect(valid({ options: [], written: true })).toBe(true);
    expect(valid({ options: [], written: false })).toBe(false);
    expect(valid({ options: options(1), written: false })).toBe(true);
  });
});

describe("sessions.answer", () => {
  const params = (answer: unknown, fields: Record<string, unknown> = {}) =>
    accepts(sessionsAnswerParamsSchema, { session: id, request: requestId, answer, ...fields });
  const entry = (fields: Record<string, unknown> = {}) => ({
    chosen: ["a"],
    written: null,
    ...fields,
  });
  const answers = (list: unknown) => ({ kind: "question", answers: list });

  test("every example of the method parses", () => {
    for (const example of methodExamples["sessions.answer"].params) {
      expect(accepts(sessionsAnswerParamsSchema, example)).toBe(true);
    }
    for (const example of methodExamples["sessions.answer"].result) {
      expect(accepts(sessionsAnswerResultSchema, example)).toBe(true);
    }
  });

  test("an approval's answer is a choice id of 1 to 64 characters", () => {
    expect(params({ kind: "approval", choice: "c" })).toBe(true);
    expect(params({ kind: "approval", choice: "c".repeat(64) })).toBe(true);
    expect(params({ kind: "approval", choice: "c".repeat(65) })).toBe(false);
    expect(params({ kind: "approval", choice: "" })).toBe(false);
    expect(params({ kind: "approval" })).toBe(false);
    expect(params({ kind: "approval", choice: 1 })).toBe(false);
  });

  test("a question's answer holds 1 to 8 entries, or null to dismiss", () => {
    expect(params(answers(null))).toBe(true);
    expect(params(answers([]))).toBe(false);
    expect(params(answers([entry()]))).toBe(true);
    expect(params(answers(Array(8).fill(entry())))).toBe(true);
    expect(params(answers(Array(9).fill(entry())))).toBe(false);
    expect(params({ kind: "question" })).toBe(false);
  });

  test("an entry chooses 0 to 16 labels of 1 to 200 characters", () => {
    const chosen = (list: unknown) => params(answers([entry({ chosen: list })]));
    expect(chosen([])).toBe(true);
    expect(chosen(Array.from({ length: 16 }, (_, index) => `o${index}`))).toBe(true);
    expect(chosen(Array.from({ length: 17 }, (_, index) => `o${index}`))).toBe(false);
    expect(chosen(["l".repeat(200)])).toBe(true);
    expect(chosen(["l".repeat(201)])).toBe(false);
    expect(chosen([""])).toBe(false);
  });

  test("an entry's written answer is 1 to 10,000 characters, or null", () => {
    const written = (text: unknown) => params(answers([entry({ written: text })]));
    expect(written(null)).toBe(true);
    expect(written("w")).toBe(true);
    expect(written("w".repeat(10_000))).toBe(true);
    expect(written("🐋".repeat(10_000))).toBe(true);
    expect(written("w".repeat(10_001))).toBe(false);
    expect(written("")).toBe(false);
    expect(written(undefined)).toBe(false);
  });

  describe("a secret's value", () => {
    const value = (text: unknown) => params({ kind: "secret", value: text });
    const message = (text: string) => {
      const result = sessionsAnswerParamsSchema.safeParse({
        session: id,
        request: requestId,
        answer: { kind: "secret", value: text },
      });
      return result.success ? "" : JSON.stringify(result.error.issues);
    };

    test("null refuses", () => {
      expect(value(null)).toBe(true);
      expect(params({ kind: "secret" })).toBe(false);
    });

    test("it has at least 4 characters, counted as code points", () => {
      expect(value("abcd")).toBe(true);
      expect(value("abc")).toBe(false);
      expect(value("")).toBe(false);
      expect(value("🐋🐋🐋🐋")).toBe(true);
      expect(value("🐋🐋🐋")).toBe(false);
    });

    test("it has at most 8,192 bytes in UTF-8", () => {
      expect(value("a".repeat(8192))).toBe(true);
      expect(value("a".repeat(8193))).toBe(false);
      expect(value("🐋".repeat(2048))).toBe(true);
      expect(value("🐋".repeat(2048) + "a")).toBe(false);
      expect(value("é".repeat(4096))).toBe(true);
      expect(value("é".repeat(4096) + "a")).toBe(false);
      expect(value("€".repeat(2730) + "ab")).toBe(true);
      expect(value("€".repeat(2730) + "abc")).toBe(false);
      expect(value("€".repeat(2731))).toBe(false);
      expect(value("a".repeat(1_000_000))).toBe(false);
    });

    test("it holds no NUL character", () => {
      expect(value("abc\0def")).toBe(false);
      expect(value("\0abcd")).toBe(false);
      expect(value("abcd\u0001")).toBe(true);
    });

    test("an error never holds the value", () => {
      for (const text of ["sk-a\0b", "sk-", "sk-" + "x".repeat(9000), "€".repeat(2731)]) {
        const issues = message(text);
        expect(issues).not.toBe("");
        expect(issues).not.toContain("sk-");
        expect(issues).not.toContain("xxx");
        expect(issues).not.toContain("€");
      }
    });

    test("each limit has its own message", () => {
      expect(message("abc")).toContain("expected at least 4 characters");
      expect(message("a".repeat(8193))).toContain("expected at most 8192 bytes in UTF-8");
      expect(message("abc\0d")).toContain("expected no NUL character");
    });
  });

  test("the session and request ids are checked, and an answer of another kind fails", () => {
    expect(params({ kind: "approval", choice: "c" }, { request: "a b" })).toBe(false);
    expect(params({ kind: "approval", choice: "c" }, { request: "x".repeat(65) })).toBe(false);
    expect(params({ kind: "approval", choice: "c" }, { session: "" })).toBe(false);
    expect(params({ kind: "secret", value: "x" })).toBe(false);
    expect(params(undefined)).toBe(false);
  });
});

describe("compaction items", () => {
  const compaction = (fields: Record<string, unknown> = {}) => ({
    ...envelope,
    kind: "compaction",
    trigger: "manual",
    status: "running",
    tokensBefore: null,
    tokensAfter: null,
    ...fields,
  });

  test("the examples hold each trigger and each status", () => {
    const items = (itemExamples as KnownItem[]).flatMap((item) =>
      item.kind === "compaction" ? [item] : [],
    );
    expect(new Set(items.map((item) => item.trigger))).toEqual(new Set(["manual", "auto"]));
    expect(new Set(items.map((item) => item.status))).toEqual(
      new Set(["running", "done", "failed", "cancelled"]),
    );
  });

  test("an item of every status parses to itself", () => {
    for (const status of ["running", "done", "cancelled"]) {
      const item = compaction({ status });
      expect(read(item)).toEqual(item);
    }
    const failed = compaction({ status: "failed", error: "It did not fit" });
    expect(read(failed)).toEqual(failed);
  });

  test("an error on a status other than failed is an unknown item", () => {
    for (const status of ["running", "done", "cancelled"]) {
      expect(read(compaction({ status, error: "No" }))).toEqual({ ...envelope, kind: "unknown" });
    }
  });

  test("a failed compaction without an error is an unknown item", () => {
    expect(read(compaction({ status: "failed" }))).toEqual({ ...envelope, kind: "unknown" });
  });

  test("an error is 1 to 4,000 characters", () => {
    const failed = (error: string) =>
      itemContentSchema.safeParse(compaction({ status: "failed", error })).success;
    expect(failed("e".repeat(4000))).toBe(true);
    expect(failed("")).toBe(false);
    expect(failed("e".repeat(4001))).toBe(false);
  });

  test("the token counts are integers or null", () => {
    const counts = (fields: Record<string, unknown>) =>
      itemContentSchema.safeParse(compaction(fields)).success;
    expect(counts({ tokensBefore: 0, tokensAfter: 10 })).toBe(true);
    expect(counts({ tokensBefore: -1 })).toBe(false);
    expect(counts({ tokensAfter: 1.5 })).toBe(false);
    expect(counts({ tokensBefore: undefined })).toBe(false);
  });

  test("an unknown trigger or status is an unknown item", () => {
    expect(read(compaction({ trigger: "scheduled" }))).toEqual({ ...envelope, kind: "unknown" });
    expect(read(compaction({ status: "paused" }))).toEqual({ ...envelope, kind: "unknown" });
  });
});
