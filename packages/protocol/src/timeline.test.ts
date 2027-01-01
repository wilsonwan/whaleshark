import { describe, expect, test } from "vite-plus/test";
import { agentIdSchema, entityListSchema, sessionStateSchema } from "./directory.ts";
import { itemExamples, unknownItemExamples } from "./examples.ts";
import {
  maxMessageLength,
  sessionsAnswerParamsSchema,
  sessionsSendParamsSchema,
  sessionsSendQueuedParamsSchema,
  timelineFetchResultSchema,
} from "./sessions.ts";
import {
  fileChangeSchema,
  itemContentSchema,
  requestDetailsSchema,
  requestItemSchema,
  timelineItemSchema,
  type KnownItem,
} from "./timeline.ts";

const id = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const envelope = { id: "item-1", seq: 1, rev: 1, time: 1765451100000 };
const read = (item: unknown) => timelineItemSchema.parse(item);

test("every example of an item parses to itself", () => {
  for (const item of itemExamples) expect(read(item)).toEqual(item);
});

test("a cleanup notice carries the ID that lets a session request setup", () => {
  const notice = {
    ...envelope,
    kind: "notice",
    text: "Cleaned packages",
    cacheCleanup: "cleanup-1",
  };
  expect(read(notice)).toEqual(notice);
  expect(itemContentSchema.safeParse({ ...notice, cacheCleanup: "" }).success).toBe(false);
});

test("a browser notice carries only a bounded tab identifier alongside its words", () => {
  const notice = {
    ...envelope,
    kind: "notice",
    text: "The agent opened a page on port 5050 in Browser.",
  };
  const browserPage = "a".repeat(32);
  expect(read({ ...notice, browserPage })).toEqual({ ...notice, browserPage });
  expect(read(notice)).toEqual(notice);
  for (const value of ["http://localhost:5050/", true, "a".repeat(33), ""])
    expect(itemContentSchema.safeParse({ ...notice, browserPage: value }).success).toBe(false);
});

test("a user message can continue a turn without a new model or effort", () => {
  const message = { ...envelope, kind: "user", text: "Skip the header" };
  const correction = { ...message, continuesTurn: true };
  expect(read(message)).toEqual(message);
  expect(read(correction)).toEqual(correction);
});

describe("a notice about changed rules", () => {
  const rules = { change: "Rb7Nd2Fg9Hk4Jm6Lp8Qs3T", added: "", removed: "- A", undone: false };
  const notice = { kind: "notice", text: "The rules changed." };
  const taken = (change: object) =>
    itemContentSchema.safeParse({ ...notice, rules: { ...rules, ...change } }).success;

  test("each side can be empty and has a limit", () => {
    expect(itemContentSchema.parse({ ...notice, rules })).toEqual({ ...notice, rules });
    expect(taken({ added: "😀".repeat(4000), removed: "" })).toBe(true);
    expect(taken({ added: "a".repeat(4001) })).toBe(false);
    expect(taken({ removed: undefined })).toBe(false);
    expect(taken({ change: "last" })).toBe(false);
    expect(taken({ undone: undefined })).toBe(false);
  });

  test("a reader takes a notice with a field that it does not know", () => {
    expect(itemContentSchema.parse({ ...notice, later: rules })).toEqual(notice);
  });
});

describe("unknown items", () => {
  test("each example is read as an unknown item, by its id, seq, rev and time", () => {
    expect(unknownItemExamples.length).toBeGreaterThan(0);
    for (const { item, read: expected } of unknownItemExamples)
      expect(read(item)).toEqual(expected);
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

  test("a stopped turn end can say what stopped it, with any word", () => {
    const end = { ...envelope, kind: "turn-end", outcome: "stopped" };
    expect(read({ ...end, stoppedBy: "pause" })).toEqual({ ...end, stoppedBy: "pause" });
    expect(read({ ...end, stoppedBy: "night-rest" })).toEqual({ ...end, stoppedBy: "night-rest" });
    for (const other of [
      { ...end, stoppedBy: "Not a word" },
      { ...end, outcome: "interrupted", stoppedBy: "pause" },
      { ...end, outcome: "failed", error: "Broke", stoppedBy: "pause" },
    ])
      expect(read(other)).toEqual({ ...envelope, kind: "unknown" });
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

  test("both ways to send now preserve an explicit request for a quick reply", () => {
    const direct = { session: id, delivery: "steer", text: "Why?", quickReply: true };
    const queued = { session: id, entry: "q1", quickReply: true };
    expect(sessionsSendParamsSchema.parse(direct)).toEqual(direct);
    expect(sessionsSendQueuedParamsSchema.parse(queued)).toEqual(queued);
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

  describe("a trust request", () => {
    const trust = { kind: "trust", folder: "/home/ada/code/api", why: null };
    const item = (fields: Record<string, unknown>) => requestItem({ details: trust, ...fields });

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

    test("an answered trust request carries no choice or answers", () => {
      const given = { outcome: "answered", trusted: true };
      expect(
        accepts(requestItemSchema, item({ ...given, choice: { label: "Yes", allows: true } })),
      ).toBe(false);
      expect(accepts(requestItemSchema, item({ ...given, answers: [] }))).toBe(false);
    });
  });

  describe("a secret request", () => {
    const secret = { kind: "secret", label: "Package registry token", reason: null };
    const item = (fields: Record<string, unknown>) => requestItem({ details: secret, ...fields });

    test("an MCP destination can accompany the legacy explanation but never the key", () => {
      const mcp = { name: "notes", scope: "project", variable: "NOTES_KEY" };
      const details = { ...secret, mcp };
      expect(requestItemSchema.parse(item({ outcome: "open", details })).details).toEqual(details);
      expect(accepts(requestItemSchema, item({ outcome: "open" }))).toBe(true);
      for (const extra of [{ scope: "other" }, { variable: "123" }, { value: "private" }])
        expect(
          accepts(
            requestItemSchema,
            item({ outcome: "open", details: { ...details, mcp: { ...mcp, ...extra } } }),
          ),
        ).toBe(false);
      expect(
        accepts(requestItemSchema, item({ outcome: "answered", details, value: "private" })),
      ).toBe(false);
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
});

describe("approval limits", () => {
  const valid = (fields: Record<string, unknown>) =>
    accepts(requestDetailsSchema, approval(fields));

  test("the separate folder choice carries the complete bounded rule and cannot shadow another choice", () => {
    const folderChoice = {
      id: "allow-folder",
      reach: "always",
      allows: true,
      label: "Allow in this folder",
      words: "ls * (one ls command with ordinary arguments)",
      project: id,
      path: "/work/site",
    };
    expect(requestDetailsSchema.parse(approval({ folderChoice }))).toEqual(
      approval({ folderChoice }),
    );
    for (const fields of [
      { id: "other" },
      { reach: "once" },
      { allows: false },
      { project: "" },
      { path: "x".repeat(4097) },
      { label: "x".repeat(101) },
      { words: "x".repeat(101) },
    ])
      expect(valid({ folderChoice: { ...folderChoice, ...fields } })).toBe(false);
    expect(
      valid({ folderChoice, choices: [choice("allow-folder", true), choice("no", false)] }),
    ).toBe(false);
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

  test("the mission that a message goes to is kept, and one that cannot be read is left out", () => {
    const read = (message: unknown) => requestDetailsSchema.parse(approval({ message }));
    const mission = "m".repeat(22);
    expect(read({ mission, title: "The website", later: 1 })).toHaveProperty("message", {
      mission,
      title: "The website",
    });
    for (const broken of [
      { mission: "m", title: "The website" },
      { mission, title: "" },
      { mission, title: "Two\nlines" },
      { mission, title: "x".repeat(101) },
      { mission },
      "website",
      null,
    ])
      expect(read(broken)).toMatchObject({ title: "Run a command", message: undefined });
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

  test("option labels are unique within a question, and may repeat between questions", () => {
    const same = [
      { label: "a", description: null },
      { label: "a", description: "other" },
    ];
    expect(valid({ options: same })).toBe(false);
    expect(accepts(requestDetailsSchema, questions(question(), question()))).toBe(true);
  });

  test("a Pi title ends at the UTF-16 boundary before the message or at the end", () => {
    const text = "🐋\nColour";
    const accepted = (titleLength: number) =>
      valid({ text, piDialog: { method: "confirm", titleLength } });
    expect(accepted(2)).toBe(true);
    expect(accepted(1)).toBe(false);
    expect(accepted(3)).toBe(false);
    expect(accepted(text.length)).toBe(true);
    expect(accepted(text.length + 1)).toBe(false);
  });

  test("a form field starts after a newline within the question", () => {
    const text = "🐋\nColour";
    expect(valid({ text, fieldStart: 3 })).toBe(true);
    expect(valid({ text, fieldStart: 2 })).toBe(false);
    expect(valid({ text: "🐋\n", fieldStart: 3 })).toBe(false);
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

  test("an error on a status other than failed is an unknown item", () => {
    for (const status of ["running", "done", "cancelled"]) {
      expect(read(compaction({ status, error: "No" }))).toEqual({ ...envelope, kind: "unknown" });
    }
  });

  test("a failed compaction without an error is an unknown item", () => {
    expect(read(compaction({ status: "failed" }))).toEqual({ ...envelope, kind: "unknown" });
  });
});

describe("threads items", () => {
  const thread = {
    id: "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K",
    session: "session-1",
    title: "Pair a phone",
  };
  const item = (fields: Record<string, unknown> = {}) => ({
    ...envelope,
    kind: "threads",
    act: "started",
    threads: [thread],
    ...fields,
  });
  const unknown = { ...envelope, kind: "unknown" };

  test("an act that this version does not know is kept", () => {
    expect(read(item({ act: "put-aside" }))).toEqual(item({ act: "put-aside" }));
    expect(read(item({ act: "Put aside" }))).toEqual(unknown);
  });

  test("a thread may have no session", () => {
    const threads = [{ ...thread, session: null }];
    expect(read(item({ threads }))).toEqual(item({ threads }));
  });

  test("holds 1 to 20 threads with a title of 1 to 200 characters each", () => {
    const longest = Array.from({ length: 20 }, () => ({ ...thread, title: "𝄞".repeat(200) }));
    expect(read(item({ threads: longest }))).toEqual(item({ threads: longest }));
    for (const threads of [
      [],
      [...longest, thread],
      [{ ...thread, title: "𝄞".repeat(201) }],
      [{ ...thread, title: "" }],
      [{ ...thread, id: "short" }],
    ])
      expect(read(item({ threads }))).toEqual(unknown);
  });

  test("a suggested thread may have one line of 1 to 200 characters", () => {
    const suggested = (about?: unknown) =>
      item({ act: "suggested", threads: [{ ...thread, ...(about !== undefined && { about }) }] });
    for (const about of [undefined, "For both systems", "𝄞".repeat(200)])
      expect(read(suggested(about))).toEqual(suggested(about));
    for (const about of ["", "𝄞".repeat(201), "Two\nlines", 1])
      expect(read(suggested(about))).toEqual(unknown);
  });

  test("one that does not match leaves the rest of the page as it is", () => {
    const result = timelineFetchResultSchema.parse({
      items: [itemExamples[0], item({ seq: 2, rev: 2, threads: [] })],
      older: false,
    });
    expect(result.items.map(({ kind }) => kind)).toEqual(["user", "unknown"]);
  });

  test("a message has 1 to 20 names of threads, or none", () => {
    const named = (names?: unknown) => ({
      ...envelope,
      kind: "user",
      text: "@Cups page",
      ...(names !== undefined && { names }),
    });
    const one = { id: "x7KdQa2Ws3Ed4Rf5Tg6Yh7", name: "a".repeat(210) };
    for (const names of [undefined, [one], Array(20).fill(one)])
      expect(read(named(names))).toEqual(named(names));
    for (const names of [
      [],
      Array(21).fill(one),
      [{ ...one, id: "short" }],
      [{ ...one, name: "" }],
      [{ ...one, name: "a".repeat(211) }],
    ])
      expect(read(named(names))).toEqual(unknown);
  });

  test("a message that was passed on may have a note, which is never empty", () => {
    const passed = (forwarded?: unknown) => ({
      ...envelope,
      kind: "user",
      text: "Go on",
      from: { session: id },
      ...(forwarded !== undefined && { forwarded }),
    });
    for (const forwarded of [undefined, {}, { note: "a".repeat(20_000) }])
      expect(read(passed(forwarded))).toEqual(passed(forwarded));
    for (const note of ["", "a".repeat(20_001), 1])
      expect(read(passed({ note }))).toMatchObject({ kind: "unknown" });
  });

  test("the first message of a suggestion says whether its task was changed", () => {
    const first = (suggestion: unknown) => ({
      ...envelope,
      kind: "user",
      text: "Go on",
      from: { session: id },
      suggestion,
    });
    for (const suggestion of [{}, { changed: true }])
      expect(read(first(suggestion))).toEqual(first(suggestion));
    expect(read(first({ later: 1 }))).toEqual(first({}));
  });

  test("news may name its threads, and never an empty list of them", () => {
    const news = (threads?: unknown) => ({
      ...envelope,
      kind: "user",
      text: "News",
      news: { reported: 1, merged: 0, decided: 0, ...(threads !== undefined && { threads }) },
    });
    expect(read(news())).toEqual(news());
    expect(read(news([thread]))).toEqual(news([thread]));
    expect(read(news([]))).toEqual(unknown);
  });
});
