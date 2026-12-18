import { itemContentSchema, maxItemBytes, type ItemContent } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import {
  cutString,
  fitContent,
  jsonBytes,
  jsonTextBytes,
  keepEnd,
  maxContentBytes,
  maxOtherStringLength,
  takeStart,
} from "./item-size.ts";
import { manyChanges } from "./test-adapters.ts";

const mib = 1024 * 1024;

const text = (character: string, length: number) => character.repeat(length);

function agent(body: string, streaming = true): ItemContent {
  return { kind: "agent", author: "Fake agent", model: "scripted", text: body, streaming };
}

function command(output: string | null): ItemContent {
  return {
    kind: "tool",
    tool: { kind: "command", command: "yes", output, outputTruncated: false, exitCode: null },
    status: "running",
    duration: null,
  };
}

function checkFits(content: ItemContent): void {
  expect(itemContentSchema.safeParse(content).success).toBe(true);
  expect(jsonBytes(content)).toBeLessThanOrEqual(maxContentBytes);
}

describe("JSON sizes", () => {
  test.each(["a", '"', "\\", "\n", "\u0001", "\u007f", "é", "€", "🐋", "\ud800", " "])(
    "%j is measured as JSON.stringify writes it",
    (character) => {
      const value = `x${character}y${character}`;
      expect(jsonTextBytes(value) + 2).toBe(Buffer.byteLength(JSON.stringify(value)));
    },
  );

  test("a start and an end are cut at code points, within their budget", () => {
    const value = "ab🐋cd";
    expect(takeStart(value, 3)).toBe("ab");
    expect(takeStart(value, 6)).toBe("ab🐋");
    expect(keepEnd(value, 5)).toBe("cd");
    expect(keepEnd(value, 6)).toBe("🐋cd");
    expect(keepEnd(value, 100)).toBe(value);
    expect(takeStart('""', 3)).toBe('"');
  });
});

describe("other strings", () => {
  test("are cut to 65,536 characters, counted as code points, ending with …", () => {
    expect(cutString(text("a", maxOtherStringLength))).toBe(text("a", maxOtherStringLength));
    const cut = cutString(text("🐋", maxOtherStringLength + 10));
    expect(Array.from(cut)).toHaveLength(maxOtherStringLength);
    expect(cut.endsWith("🐋…")).toBe(true);
  });

  test("a command line, a path, an input and an error are cut", () => {
    const long = text("c", 100_000);
    const fitted = fitContent({
      kind: "tool",
      tool: {
        kind: "other",
        name: long,
        summary: long,
        input: long,
        output: null,
        outputTruncated: false,
      },
      status: "running",
      duration: null,
    }).content;
    if (fitted.kind !== "tool" || fitted.tool.kind !== "other") throw new Error("expected a tool");
    for (const value of [fitted.tool.name, fitted.tool.summary, fitted.tool.input]) {
      expect(Array.from(value ?? "")).toHaveLength(maxOtherStringLength);
    }
    const error = fitContent({ kind: "turn-end", outcome: "failed", error: long }).content;
    expect(error).toMatchObject({ error: `${text("c", maxOtherStringLength - 1)}…` });
    const read = fitContent({
      kind: "tool",
      tool: { kind: "read", path: long, lines: null },
      status: "done",
      duration: 1,
    }).content;
    expect(read).toMatchObject({ tool: { path: `${text("c", maxOtherStringLength - 1)}…` } });
  });

  test("strings that still pass the limit once cut are shortened until the item fits", () => {
    // Control characters take six bytes each in JSON.
    const wide = text("\u0001", 100_000);
    const fitted = fitContent({
      kind: "tool",
      tool: {
        kind: "other",
        name: wide,
        summary: wide,
        input: wide,
        output: "out",
        outputTruncated: false,
      },
      status: "running",
      duration: null,
    }).content;
    checkFits(fitted);
  });
});

describe("messages and thinking", () => {
  test("a message within the limit is left as it is", () => {
    const content = agent(text("a", 1000));
    expect(fitContent(content)).toEqual({ content });
  });

  test.each([
    ["ASCII", "a"],
    ["four-byte characters", "🐋"],
    ["control characters", "\u0001"],
  ])(
    "a message of %s past the limit is finished, and the rest goes on with no text lost",
    (_, character) => {
      const body = text(character, Math.ceil((1.6 * mib) / jsonTextBytes(character)));
      const parts: string[] = [];
      let content: ItemContent = agent(body);
      for (;;) {
        const fitted = fitContent(content);
        checkFits(fitted.content);
        if (fitted.content.kind !== "agent") throw new Error("expected a message");
        parts.push(fitted.content.text);
        if (fitted.rest === undefined) {
          expect(fitted.content.streaming).toBe(true);
          break;
        }
        expect(fitted.content.streaming).toBe(false);
        content = agent(fitted.rest);
      }
      expect(parts.length).toBeGreaterThan(1);
      expect(parts.join("")).toBe(body);
    },
  );

  test("thinking past the limit is finished the same way", () => {
    const body = text("t", 2 * mib);
    const fitted = fitContent({ kind: "thinking", text: body, streaming: true });
    checkFits(fitted.content);
    expect(fitted.content).toMatchObject({ kind: "thinking", streaming: false });
    expect((fitted.content as { text: string }).text + (fitted.rest ?? "")).toBe(body);
  });
});

describe("output", () => {
  test("output past the limit loses its oldest part, keeps its end, and is marked truncated", () => {
    const output = Array.from({ length: 200_000 }, (_, index) => `line ${index}\n`).join("");
    const fitted = fitContent(command(output)).content;
    checkFits(fitted);
    if (fitted.kind !== "tool" || fitted.tool.kind !== "command")
      throw new Error("expected a command");
    expect(fitted.tool.outputTruncated).toBe(true);
    expect(output.endsWith(fitted.tool.output ?? "")).toBe(true);
    expect(jsonBytes(fitted)).toBeGreaterThan(maxContentBytes - 16);
  });

  test("output within the limit is kept whole", () => {
    expect(fitContent(command("ok\n")).content).toEqual(command("ok\n"));
  });

  test("search, fetch and other tools keep the end of their output too", () => {
    const output = text("o", 2 * mib);
    for (const tool of [
      { kind: "search", query: "q", path: null, results: 1, output, outputTruncated: false },
      { kind: "fetch", url: "https://example.com", output, outputTruncated: false },
      { kind: "other", name: "n", summary: null, input: null, output, outputTruncated: false },
    ] as const) {
      const fitted = fitContent({ kind: "tool", tool, status: "done", duration: 1 }).content;
      checkFits(fitted);
      expect(fitted).toMatchObject({ tool: { outputTruncated: true } });
    }
  });
});

function fitLargeEdit(content: ItemContent): ItemContent {
  const edit =
    content.kind === "tool"
      ? content.tool
      : content.kind === "request" && content.details.kind === "approval"
        ? content.details.subject
        : undefined;
  if (edit?.kind !== "edit") throw new Error("expected an edit");
  const input = jsonBytes(content);
  const original = Object.getOwnPropertyDescriptor(Buffer, "byteLength")!;
  const byteLength = Buffer.byteLength.bind(Buffer);
  let measured = 0;
  const limit = 5 * edit.changes.length;
  let encoded = 0;
  let fitting = true;
  function toJSON(this: unknown) {
    if (fitting && ++encoded > limit) throw new Error(`Encoded ${encoded} changes, limit ${limit}`);
    return this;
  }
  for (const change of edit.changes) Object.assign(change, { toJSON });
  Buffer.byteLength = (...args) => {
    const bytes = byteLength(...args);
    measured += bytes;
    if (measured > 4 * input)
      throw new Error(`Measured ${measured} bytes for ${input} bytes of input`);
    return bytes;
  };
  try {
    const fitted = fitContent(content).content;
    expect(measured).toBeGreaterThanOrEqual(input);
    expect(encoded).toBeGreaterThan(0);
    return fitted;
  } finally {
    fitting = false;
    Object.defineProperty(Buffer, "byteLength", original);
  }
}

describe("edits", () => {
  const lines = (count: number, file: string) =>
    Array.from({ length: count }, (_, index) => ({
      kind: "added" as const,
      text: `${file} line ${index}: ${text("x", 60)}`,
    }));
  const change = (path: string, count: number) => ({
    change: "modified" as const,
    path,
    binary: false,
    hunks: [
      { oldStart: 1, newStart: 1, lines: lines(count / 2, path) },
      { oldStart: 500, newStart: 500, lines: lines(count / 2, path) },
    ],
    linesOmitted: 0,
  });
  const edit = (changes: unknown[]): ItemContent =>
    itemContentSchema.parse({
      kind: "tool",
      tool: { kind: "edit", changes, changesOmitted: 0 },
      status: "running",
      duration: null,
    });

  test("lines are dropped from the end, change by change from the last, and counted", () => {
    const content = edit([change("a.ts", 10_000), change("b.ts", 10_000), change("c.ts", 10_000)]);
    const fitted = fitContent(content).content;
    checkFits(fitted);
    if (fitted.kind !== "tool" || fitted.tool.kind !== "edit") throw new Error("expected an edit");
    const [a, b, c] = fitted.tool.changes;
    expect(fitted.tool.changesOmitted).toBe(0);
    expect(c?.linesOmitted).toBe(10_000);
    expect(c?.hunks).toEqual([]);
    expect(b?.linesOmitted).toBeGreaterThan(0);
    expect(a?.linesOmitted).toBe(0);
    const kept = (b?.hunks ?? []).reduce((sum, hunk) => sum + hunk.lines.length, 0);
    expect(kept + (b?.linesOmitted ?? 0)).toBe(10_000);
    expect(b?.hunks?.[0]?.lines[0]?.text).toBe(`b.ts line 0: ${text("x", 60)}`);
  });

  test("when the changes do not fit with no hunks at all, the last changes are dropped", () => {
    const path = (index: number) => `${index}/${text("p", 60_000)}`;
    const changes = Array.from({ length: 40 }, (_, index) => ({
      change: "added",
      path: path(index),
      binary: false,
      hunks: [{ oldStart: 0, newStart: 1, lines: [{ kind: "added", text: "x" }] }],
      linesOmitted: 0,
    }));
    const fitted = fitContent(edit(changes)).content;
    checkFits(fitted);
    if (fitted.kind !== "tool" || fitted.tool.kind !== "edit") throw new Error("expected an edit");
    expect(fitted.tool.changes.length + fitted.tool.changesOmitted).toBe(40);
    expect(fitted.tool.changesOmitted).toBeGreaterThan(20);
    expect(
      fitted.tool.changes.every((each) => each.hunks?.length === 0 && each.linesOmitted === 1),
    ).toBe(true);
  });

  test("an edit of 70,000 changes is fitted with linear work, keeping as many changes as fit", () => {
    const content = edit(manyChanges(70_000));
    const fitted = fitLargeEdit(content);
    checkFits(fitted);
    if (fitted.kind !== "tool" || fitted.tool.kind !== "edit") throw new Error("expected an edit");
    const { changes, changesOmitted } = fitted.tool;
    expect(changes.length + changesOmitted).toBe(70_000);
    expect(changesOmitted).toBeGreaterThan(0);
    expect(changes.every((each) => each.hunks?.length === 0 && each.linesOmitted === 4)).toBe(true);
    const next = { ...changes[0], path: `src/module-${changes.length}/index.ts` };
    const longer = {
      ...fitted,
      tool: { ...fitted.tool, changes: [...changes, next], changesOmitted: changesOmitted - 1 },
    };
    expect(jsonBytes(longer)).toBeGreaterThan(maxContentBytes);
  });

  test("a binary change keeps no hunks, and a rename keeps its old path", () => {
    const fitted = fitContent(
      edit([
        change("big.ts", 30_000),
        { change: "renamed", path: "b", oldPath: "a", binary: false, hunks: [], linesOmitted: 0 },
        { change: "modified", path: "logo.png", binary: true, linesOmitted: 0 },
      ]),
    ).content;
    checkFits(fitted);
    expect(fitted).toMatchObject({
      tool: {
        changes: [
          { path: "big.ts" },
          { change: "renamed", oldPath: "a", hunks: [] },
          { binary: true, linesOmitted: 0 },
        ],
      },
    });
  });
});

describe("requests", () => {
  const choices = [
    { id: "yes", label: "Allow", allows: true },
    { id: "no", label: "Deny", allows: false },
  ];
  const approval = (subject: unknown): ItemContent =>
    itemContentSchema.parse({
      kind: "request",
      request: "r1",
      details: { kind: "approval", title: "Edit files", reason: null, subject, choices },
      outcome: "open",
    });

  test("an approval of 70,000 changes is fitted with linear work, keeping as many changes as fit", () => {
    const content = approval({ kind: "edit", changes: manyChanges(70_000), changesOmitted: 0 });
    const fitted = fitLargeEdit(content);
    checkFits(fitted);
    if (fitted.kind !== "request" || fitted.details.kind !== "approval") {
      throw new Error("expected an approval");
    }
    const { subject } = fitted.details;
    if (subject.kind !== "edit") throw new Error("expected an edit subject");
    expect(subject.changes.length + subject.changesOmitted).toBe(70_000);
    expect(subject.changesOmitted).toBeGreaterThan(0);
    expect(fitted.details.choices).toEqual(choices);
  });

  test("a command and a tool's input are cut, and the choices are kept", () => {
    const long = text("x", 200_000);
    const cut = `${text("x", maxOtherStringLength - 1)}…`;
    expect(fitContent(approval({ kind: "command", command: long })).content).toMatchObject({
      details: { subject: { command: cut }, choices },
    });
    expect(
      fitContent(approval({ kind: "tool", name: "deploy", input: long })).content,
    ).toMatchObject({ details: { subject: { name: "deploy", input: cut }, choices } });
  });

  test("a question at its largest, answered, fits in 1 MiB with every label and choice kept", () => {
    const labels = (question: number) =>
      Array.from(
        { length: 16 },
        (_, option) => text("\u0001", 198) + String.fromCharCode(16 + question, 16 + option),
      );
    const answeredBy = { session: text("\u0001", 200) };
    const questions = Array.from({ length: 8 }, (_, question) => ({
      text: text("\u0001", 4000),
      header: text("\u0001", 100),
      options: labels(question).map((label) => ({ label, description: text("\u0001", 4000) })),
      multiple: true,
      written: true,
    }));
    const answers = questions.map((_, question) => ({
      chosen: labels(question),
      written: text("\u0001", 10_000),
    }));
    const content = itemContentSchema.parse({
      kind: "request",
      request: text("r", 64),
      details: { kind: "question", questions },
      outcome: "answered",
      answers,
      answeredBy,
    });
    expect(jsonBytes(content)).toBeGreaterThan(maxContentBytes);
    const fitted = fitContent(content).content;
    checkFits(fitted);
    expect(itemContentSchema.parse(fitted)).toEqual(fitted);
    if (fitted.kind !== "request" || fitted.details.kind !== "question") {
      throw new Error("expected a question");
    }
    expect(
      fitted.details.questions.map((question) => question.options.map((o) => o.label)),
    ).toEqual(questions.map((_, question) => labels(question)));
    expect(fitted.answeredBy).toEqual(answeredBy);
    const last = Number.MAX_SAFE_INTEGER;
    expect(
      jsonBytes({ ...fitted, id: text("🐋", 100), seq: last, rev: last, time: last }),
    ).toBeLessThanOrEqual(maxItemBytes);
    expect(fitted.answers?.map((answer) => answer.chosen)).toEqual(answers.map((a) => a.chosen));
    // 152 strings are cut, and one more character in each adds at most 6 bytes: 912 in all.
    expect(jsonBytes(fitted)).toBeGreaterThan(maxContentBytes - 1024);
  });

  test("a cap below the length of the labels still keeps the labels and the choices whole", () => {
    const labels = (question: number) =>
      Array.from({ length: 16 }, (_, option) => `${question}-${option}-${text("l", 190)}`);
    const questions = Array.from({ length: 8 }, (_, question) => ({
      text: text("t", 4000),
      header: text("h", 100),
      options: labels(question).map((label) => ({ label, description: text("d", 4000) })),
      multiple: true,
      written: true,
    }));
    const answers = questions.map((_, question) => ({
      chosen: labels(question),
      written: text("w", 10_000),
    }));
    const question = itemContentSchema.parse({
      kind: "request",
      request: "r1",
      details: { kind: "question", questions },
      outcome: "answered",
      answers,
    });
    const fittedQuestion = fitContent(question, 80_000).content;
    expect(jsonBytes(fittedQuestion)).toBeLessThanOrEqual(80_000);
    expect(itemContentSchema.parse(fittedQuestion)).toEqual(fittedQuestion);
    if (fittedQuestion.kind !== "request" || fittedQuestion.details.kind !== "question") {
      throw new Error("expected a question");
    }
    const cut = fittedQuestion.details.questions.flatMap((q) => [
      q.text,
      ...q.options.map((option) => option.description ?? ""),
    ]);
    expect(Math.max(...cut.map((value) => value.length))).toBeLessThan(labels(0)[0]?.length ?? 0);
    expect(
      fittedQuestion.details.questions.map((q) => q.options.map((option) => option.label)),
    ).toEqual(questions.map((_, index) => labels(index)));
    expect(fittedQuestion.answers?.map((answer) => answer.chosen)).toEqual(
      answers.map((answer) => answer.chosen),
    );

    const choices = Array.from({ length: 8 }, (_, index) => ({
      id: `${index}${text("i", 63)}`,
      label: `${index}${text("c", 99)}`,
      allows: index % 2 === 0,
    }));
    const approval = itemContentSchema.parse({
      kind: "request",
      request: "r1",
      details: {
        kind: "approval",
        title: text("t", 200),
        reason: text("r", 4000),
        subject: { kind: "command", command: text("x", 10_000) },
        choices,
      },
      outcome: "open",
    });
    const fittedApproval = fitContent(approval, 1_900).content;
    expect(jsonBytes(fittedApproval)).toBeLessThanOrEqual(1_900);
    if (fittedApproval.kind !== "request" || fittedApproval.details.kind !== "approval") {
      throw new Error("expected an approval");
    }
    const { title, reason, subject } = fittedApproval.details;
    expect(title.length).toBeLessThan(64);
    expect(reason?.length).toBeLessThan(64);
    expect(subject).toMatchObject({ command: expect.stringMatching(/^x{0,62}…$/) });
    expect(fittedApproval.details.choices).toEqual(choices);
  });

  test("a trust request, open or answered, is kept whole at its largest, and a budget too small for it does not throw", () => {
    for (const closing of [{ outcome: "open" }, { outcome: "answered", trusted: false }]) {
      const trust = itemContentSchema.parse({
        kind: "request",
        request: "r1",
        details: { kind: "trust", folder: "/".padEnd(4095, "f"), why: "w".repeat(4000) },
        ...closing,
      });
      expect(fitContent(trust).content).toEqual(trust);
      expect(() => fitContent(trust, 1_000)).not.toThrow();
    }
  });
});

describe("every version", () => {
  test("fits in 1 MiB with its id, seq, rev and time", () => {
    const fitted = fitContent(command(text("\u0001", 3 * mib))).content;
    const item = {
      id: text("🐋", 100),
      seq: Number.MAX_SAFE_INTEGER,
      rev: Number.MAX_SAFE_INTEGER,
      time: Number.MAX_SAFE_INTEGER,
      ...fitted,
    };
    expect(jsonBytes(item)).toBeLessThanOrEqual(maxItemBytes);
  });
});
