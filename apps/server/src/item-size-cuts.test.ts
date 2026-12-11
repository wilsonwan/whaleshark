import { itemContentSchema, type ItemContent } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { fitContent } from "./item-size.ts";

const choices = [
  { id: "allow", label: "Allow", allows: true },
  { id: "deny", label: "Deny", allows: false },
];

function approval(fields: Record<string, unknown> = {}, subject?: unknown): ItemContent {
  return {
    kind: "request",
    request: "r1",
    details: {
      kind: "approval",
      title: "Run it",
      reason: null,
      subject: subject ?? { kind: "command", command: "ls" },
      choices,
      ...fields,
    },
    outcome: "open",
  } as ItemContent;
}

function question(fields: Record<string, unknown> = {}, option: Record<string, unknown> = {}) {
  return {
    kind: "request",
    request: "r1",
    details: {
      kind: "question",
      questions: [
        {
          text: "Which?",
          header: null,
          options: [{ label: "One", description: null, ...option }],
          multiple: false,
          written: true,
          ...fields,
        },
      ],
    },
    outcome: "open",
  } as ItemContent;
}

const secret = (fields: Record<string, unknown>): ItemContent => ({
  kind: "request",
  request: "r1",
  details: { kind: "secret", label: "Token", reason: null, ...fields },
  outcome: "open",
});

const fields: {
  name: string;
  max: number;
  make: (text: string) => ItemContent;
  read: (c: any) => string;
}[] = [
  {
    name: "a notice's text",
    max: 4000,
    make: (text) => ({ kind: "notice", text }),
    read: (c) => c.text,
  },
  {
    name: "a failed compaction's error",
    max: 4000,
    make: (error) => ({
      kind: "compaction",
      trigger: "auto",
      status: "failed",
      tokensBefore: null,
      tokensAfter: null,
      error,
    }),
    read: (c) => c.error,
  },
  {
    name: "an approval's title",
    max: 200,
    make: (title) => approval({ title }),
    read: (c) => c.details.title,
  },
  {
    name: "an approval's reason",
    max: 4000,
    make: (reason) => approval({ reason }),
    read: (c) => c.details.reason,
  },
  {
    name: "the name of an approval's tool",
    max: 200,
    make: (name) => approval({}, { kind: "tool", name, input: null }),
    read: (c) => c.details.subject.name,
  },
  {
    name: "a question's text",
    max: 4000,
    make: (text) => question({ text }),
    read: (c) => c.details.questions[0].text,
  },
  {
    name: "a question's header",
    max: 100,
    make: (header) => question({ header }),
    read: (c) => c.details.questions[0].header,
  },
  {
    name: "an option's description",
    max: 4000,
    make: (description) => question({}, { description }),
    read: (c) => c.details.questions[0].options[0].description,
  },
  {
    name: "a trust request's why",
    max: 4000,
    make: (why) => ({
      kind: "request",
      request: "r1",
      details: { kind: "trust", folder: "/srv/api", why },
      outcome: "open",
    }),
    read: (c) => c.details.why,
  },
  {
    name: "a secret request's label",
    max: 100,
    make: (label) => secret({ label }),
    read: (c) => c.details.label,
  },
  {
    name: "a secret request's reason",
    max: 1000,
    make: (reason) => secret({ reason }),
    read: (c) => c.details.reason,
  },
  {
    name: "a written answer",
    max: 10_000,
    make: (written) =>
      ({
        ...question(),
        outcome: "answered",
        answers: [{ chosen: [], written }],
      }) as ItemContent,
    read: (c) => c.answers[0].written,
  },
];

describe("a string the protocol bounds", () => {
  test.each(fields)("$name is kept at its bound", ({ make, read, max }) => {
    const content = make("é".repeat(max));
    const fitted = fitContent(content).content;
    expect(read(fitted)).toBe("é".repeat(max));
    expect(fitted).toEqual(content);
  });

  test.each(fields)(
    "$name is cut to its bound, counted as code points, past it",
    ({ make, read, max }) => {
      const fitted = fitContent(make("🐋".repeat(max + 1))).content;
      expect(Array.from(read(fitted))).toHaveLength(max);
      expect(read(fitted)).toBe(`${"🐋".repeat(max - 1)}…`);
      expect(itemContentSchema.safeParse(fitted).success).toBe(true);
    },
  );

  test("the ids and labels that answers name are never cut", () => {
    const label = "l".repeat(100);
    const content = approval({
      choices: [
        { id: "a".repeat(64), label, allows: true },
        { id: "b", label: "Deny", allows: false },
      ],
    });
    expect(fitContent(content).content).toEqual(content);
  });
});
