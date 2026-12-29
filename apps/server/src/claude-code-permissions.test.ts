import { askWords } from "./request-words.ts";
import { plainText } from "./clean-text.ts";
import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import {
  maxOptionLabelLength,
  maxQuestionHeaderLength,
  maxQuestionTextLength,
  maxRequestReasonLength,
  maxRequestTitleLength,
  maxToolNameLength,
  requestDetailsSchema,
  type Answer,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import {
  allowOnceId,
  allowSessionId,
  denyId,
  describeCall,
  modeMismatch,
  permissionOptions,
  resultOf,
  switchOutcome,
  type CallFiles,
  type CallOptions,
} from "./claude-code-permissions.ts";

const folder = "/work/project";
const deniedMessage = "The user denied this action.";
const dismissedMessage = "The user dismissed the questions and did not answer them.";

function files(existing: readonly string[] = []): CallFiles & { asked: string[] } {
  const asked: string[] = [];
  return {
    folder,
    asked,
    exists(path) {
      asked.push(path);
      return existing.includes(path);
    },
  };
}

const rule: PermissionUpdate = {
  type: "addRules",
  rules: [{ toolName: "Bash", ruleContent: "echo:*" }],
  behavior: "allow",
  destination: "localSettings",
};
const mode: PermissionUpdate = {
  type: "setMode",
  mode: "acceptEdits",
  destination: "userSettings",
};
const unknownUpdate = {
  type: "grantEverything",
  destination: "session",
} as unknown as PermissionUpdate;

function describe1(
  tool: string,
  input: Record<string, unknown>,
  options: CallOptions = {},
  seen = files(),
) {
  const described = describeCall(tool, input, options, seen, plainText);
  if ("denial" in described) throw new Error(described.denial);
  expect(requestDetailsSchema.safeParse(described.details).success).toBe(true);
  return described;
}

function approval(described: ReturnType<typeof describe1>) {
  if (described.details.kind !== "approval") throw new Error("expected an approval");
  return described.details;
}

type Line = [kind: string, text: string];
const removed = (text: string): Line => ["removed", text];
const added = (text: string): Line => ["added", text];
const edited = (path: string, change: string, ...hunks: Line[][]) => ({
  kind: "edit",
  changesOmitted: 0,
  changes: [
    {
      change,
      path,
      binary: false,
      linesOmitted: 0,
      hunks: hunks.map((lines) => ({
        oldStart: 0,
        newStart: 0,
        lines: lines.map(([kind, text]) => ({ kind, text })),
      })),
    },
  ],
});

describe("the modes", () => {
  test.each([
    ["ask", "default"],
    ["accept-edits", "acceptEdits"],
    ["auto", "auto"],
    ["full-access", "bypassPermissions"],
  ] as const)(
    "%s runs Claude Code in %s with a host that answers, bypassing allowed and the auto fallback on",
    (ladder, claude) => {
      expect(permissionOptions(ladder, true)).toEqual({
        permissionMode: claude,
        allowDangerouslySkipPermissions: true,
        permissionPrompts: "host",
        askWhenAutoModeCannotCheck: true,
        settingSources: ["user", "project", "local"],
      });
    },
  );

  test("a project that is not trusted loads the user's settings alone", () => {
    expect(permissionOptions("ask", false).settingSources).toEqual(["user"]);
  });

  test("a reported mode that matches, as `manual` too, gives no text, and any other names the mode", () => {
    expect(modeMismatch("ask", "default", plainText)).toBeUndefined();
    expect(modeMismatch("ask", "manual", plainText)).toBeUndefined();
    expect(modeMismatch("full-access", "bypassPermissions", plainText)).toBeUndefined();
    expect(modeMismatch("auto", "default", plainText)).toBe(
      'Claude Code would not run in the mode auto: it started in its mode "default" instead.',
    );
    expect(modeMismatch("auto", undefined, plainText)).toBe(
      "Claude Code would not run in the mode auto: it did not say which mode it started in.",
    );
    expect(modeMismatch("ask", 7, plainText)).toContain("did not say");
    expect(modeMismatch("ask", "", plainText)).toContain("did not say");
  });
});

describe("the title", () => {
  test.each([
    ["Bash", "Run a command"],
    ["Edit", "Edit a file"],
    ["MultiEdit", "Edit a file"],
    ["Write", "Write a file"],
    ["NotebookEdit", "Edit a notebook"],
    ["mcp__notes__lookup", "Use a tool"],
    ["constructor", "Use a tool"],
  ])("%s without a prompt sentence is %s", (tool, title) => {
    expect(approval(describe1(tool, {})).title).toBe(title);
  });

  test("the prompt's sentence wins when it is not empty, and is cut to its limit", () => {
    expect(approval(describe1("Bash", {}, { title: "Claude wants to run ls" })).title).toBe(
      "Claude wants to run ls",
    );
    expect(describe1("Bash", { command: "ls" }).more).toBeUndefined();
    expect(describe1("Bash", { command: "ls", dangerouslyDisableSandbox: true }).more).toBe(
      "Runs outside the sandbox",
    );
    expect(approval(describe1("Bash", {}, { title: "" })).title).toBe("Run a command");
    expect(approval(describe1("Bash", {}, { title: "   " })).title).toBe("Run a command");
    const cut = approval(describe1("Bash", {}, { title: "x".repeat(900) })).title;
    expect(Array.from(cut)).toHaveLength(maxRequestTitleLength);
    expect(cut.endsWith("…")).toBe(true);
  });
});

describe("the reason", () => {
  test.each<[CallOptions, string | null]>([
    [{}, null],
    [{ description: "", decisionReason: "  ", agentID: "" }, null],
    [{ description: "Why one", decisionReason: "Why two" }, "Why one\n\nWhy two"],
    [{ decisionReason: "Why two" }, "Why two"],
    [{ description: "Why one", decisionReason: "" }, "Why one"],
    [{ agentID: "agent-1" }, "From a subagent."],
    [{ agentID: "agent-1", description: "Looks around" }, "From a subagent. Looks around"],
    [{ autoModeUnchecked: true }, "Auto mode could not check this action."],
    [
      { autoModeUnchecked: true, agentID: "a", decisionReason: "Because" },
      "From a subagent. Auto mode could not check this action. Because",
    ],
  ])("of %j is %j", (options, reason) => {
    expect(approval(describe1("Bash", {}, options)).reason).toBe(reason);
  });

  test("is cut to its limit", () => {
    const reason = approval(describe1("Bash", {}, { description: "y".repeat(9000) })).reason;
    expect(Array.from(reason ?? "")).toHaveLength(maxRequestReasonLength);
  });
});

describe("the subject", () => {
  test("Bash is a command", () => {
    expect(approval(describe1("Bash", { command: "rm -rf build" })).subject).toEqual({
      kind: "command",
      command: "rm -rf build",
    });
    expect(approval(describe1("Bash", {})).subject).toEqual({ kind: "command", command: "" });
  });

  test("Edit is one modified change with one hunk of removed lines, then added lines, with no line for an empty text or after a final line break", () => {
    expect(
      approval(
        describe1("Edit", { file_path: "src/a.ts", old_string: "one\ntwo\n", new_string: "three" }),
      ).subject,
    ).toEqual(edited("src/a.ts", "modified", [removed("one"), removed("two"), added("three")]));
    expect(
      approval(describe1("Edit", { file_path: "a", old_string: "", new_string: "x\n\n" })).subject,
    ).toEqual(edited("a", "modified", [added("x"), added("")]));
  });

  test("MultiEdit is one hunk for each edit", () => {
    const edits = [
      { old_string: "a", new_string: "b" },
      { old_string: "c", new_string: "d" },
      "not an edit",
    ];
    expect(approval(describe1("MultiEdit", { file_path: "src/a.ts", edits })).subject).toEqual(
      edited("src/a.ts", "modified", [removed("a"), added("b")], [removed("c"), added("d")], []),
    );
  });

  test("Write is added with its content as added lines when the file does not exist, else modified, asking for the path in the folder or as it is when absolute", () => {
    const fresh = files();
    expect(
      approval(describe1("Write", { file_path: "src/new.ts", content: "a\nb\n" }, {}, fresh))
        .subject,
    ).toEqual(edited("src/new.ts", "added", [added("a"), added("b")]));
    expect(fresh.asked).toEqual([`${folder}/src/new.ts`]);
    const existing = files([`${folder}/src/a.ts`]);
    const write = describe1(
      "Write",
      { file_path: "src/a.ts", content: "x" },
      {},
      {
        ...existing,
        oldText: "one\ntwo\n",
      },
    );
    const relative = approval(write);
    expect(relative.subject).toEqual(
      edited("src/a.ts", "modified", [removed("one"), removed("two"), added("x")]),
    );
    expect(askWords(relative, write)).toBe("Replace all of a.ts?");
    const seen = files(["/etc/hosts"]);
    const absolute = approval(
      describe1("Write", { file_path: "/etc/hosts", content: "x" }, {}, seen),
    ).subject;
    expect(absolute).toEqual(edited("/etc/hosts", "modified"));
    expect(seen.asked).toEqual(["/etc/hosts"]);
  });

  test.each([
    { limit: "item size", oldText: ("a".repeat(1024) + "\n").repeat(1000), content: "new\n" },
    {
      limit: "line length",
      oldText: JSON.stringify({ text: "a".repeat(70_000), value: 1 }),
      content: JSON.stringify({ text: "a".repeat(70_000), value: 2 }),
    },
  ])(
    "a replacement over the $limit limit keeps its question without a partial preview",
    ({ oldText, content }) => {
      const write = describe1(
        "Write",
        { file_path: "large.txt", content },
        {},
        { ...files([`${folder}/large.txt`]), oldText },
      );
      const details = approval(write);
      expect(askWords(details, write)).toBe("Replace all of large.txt?");
      expect(details.subject.kind === "edit" && details.subject.changes[0]?.hunks).toHaveLength(0);
    },
  );

  test("any other tool, an MCP tool too, is a tool with its input as JSON, its name cut to its limit, and an empty name named", () => {
    expect(
      approval(describe1("mcp__notes__lookup", { query: "x", nested: { limit: 3 } })).subject,
    ).toEqual({
      kind: "tool",
      name: "mcp__notes__lookup",
      input: '{"query":"x","nested":{"limit":3}}',
    });
    expect(approval(describe1("NotebookEdit", { notebook_path: "a.ipynb" })).subject).toEqual({
      kind: "tool",
      name: "NotebookEdit",
      input: '{"notebook_path":"a.ipynb"}',
    });
    const { subject } = approval(describe1("t".repeat(500), {}));
    expect(subject.kind === "tool" && Array.from(subject.name)).toHaveLength(maxToolNameLength);
    expect(approval(describe1("", {})).subject).toMatchObject({
      kind: "tool",
      name: "(unnamed tool)",
    });
  });

  test("a call with a text over the limit, an edit of a very long text too, gives a request that fits the protocol", () => {
    const { details } = describe1("Write", {
      file_path: "big.txt",
      content: "line of text\n".repeat(120_000),
    });
    expect(Buffer.byteLength(JSON.stringify(details))).toBeLessThan(1024 * 1024);
    const change =
      details.kind === "approval" && details.subject.kind === "edit"
        ? details.subject.changes[0]
        : undefined;
    expect(change?.linesOmitted).toBeGreaterThan(0);
    const other = describe1("mcp__x__y", { text: "z".repeat(300_000) }, { title: "t".repeat(300) });
    expect(Buffer.byteLength(JSON.stringify(other.details))).toBeLessThan(1024 * 1024);
  });
});

describe("the choices", () => {
  const all = [allowOnceId, allowSessionId, denyId];
  const once = [allowOnceId, denyId];

  test("a call with suggestions offers all three, in order, with their labels", () => {
    const { choices } = approval(describe1("Bash", {}, { suggestions: [rule] }));
    expect(choices).toEqual([
      { id: "allow-once", label: "Allow once", allows: true, reach: "once" },
      {
        id: "allow-session",
        label: "Allow for this session",
        allows: true,
        reach: "session",
        words: "Bash(echo:*)",
      },
      { id: "deny", label: "Deny", allows: false },
    ]);
  });

  test.each<[string, CallOptions, string[]]>([
    ["no suggestions", {}, once],
    ["an empty list of suggestions", { suggestions: [] }, once],
    ["a ban on lasting rules", { suggestions: [rule], suppressAlwaysAllowRule: true }, once],
    ["a call auto mode could not check", { suggestions: [rule], autoModeUnchecked: true }, once],
    ["a suggestion that only sets the mode", { suggestions: [mode] }, once],
    ["a suggestion of an unknown type", { suggestions: [unknownUpdate] }, once],
    ["an unknown suggestion beside a rule", { suggestions: [unknownUpdate, rule] }, all],
    ["a subagent's call", { suggestions: [rule], agentID: "agent-1" }, all],
  ])("%s offers %#", (_name, options, ids) => {
    expect(approval(describe1("Bash", {}, options)).choices.map((choice) => choice.id)).toEqual(
      ids,
    );
  });
});

describe("an answer to an approval", () => {
  const input = { command: "echo ok" };

  test("allow once allows with the input and carries no permission update", () => {
    const { call } = describe1("Bash", input, { suggestions: [rule] });
    const { result, refused } = resultOf(call, { kind: "approval", choice: allowOnceId });
    expect(result).toEqual({ behavior: "allow", updatedInput: input });
    expect(refused).toBe(false);
  });

  test("allow for this session carries each rule suggestion with the session as its destination, never one that sets the mode or is unknown, and leaves the suggestions as they were", () => {
    const directories: PermissionUpdate = {
      type: "addDirectories",
      directories: ["/tmp/more"],
      destination: "projectSettings",
    };
    const suggestions = [mode, { ...rule }, unknownUpdate, directories];
    const { call, details } = describe1("Bash", input, { suggestions });
    expect(details).toMatchObject({
      choices: [
        { id: allowOnceId },
        { words: "Bash(echo:*) · Add folder /tmp/more" },
        { id: denyId },
      ],
    });
    const { result, refused } = resultOf(call, { kind: "approval", choice: allowSessionId });
    expect(result).toEqual({
      behavior: "allow",
      updatedInput: input,
      updatedPermissions: [
        { ...rule, destination: "session" },
        { ...directories, destination: "session" },
      ],
    });
    expect(refused).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/userSettings|projectSettings|localSettings/);
    expect(suggestions[1]?.destination).toBe("localSettings");
  });

  test("a long native rule stays whole on the card and keeps its session destination", () => {
    const ruleContent = "src/" + "nested/".repeat(20) + "*";
    const suggestion = { ...rule, rules: [{ toolName: "Read", ruleContent }] };
    const described = describe1("Read", { file_path: "src/a" }, { suggestions: [suggestion] });
    const { choices, reason } = approval(described);
    expect(choices[1]).toMatchObject({ id: allowSessionId, words: "The rules shown on this card" });
    expect(reason).toContain(`Read(${ruleContent})`);
    expect(
      resultOf(described.call, { kind: "approval", choice: allowSessionId }).result,
    ).toMatchObject({ updatedPermissions: [{ ...suggestion, destination: "session" }] });
  });

  test("punctuation in a native rule cannot turn it into several rules on the card", () => {
    const shown = (...contents: string[]) => {
      const rules = contents.map((ruleContent) => ({ toolName: "Read", ruleContent }));
      const described = describe1(
        "Read",
        { file_path: "a" },
        { suggestions: [{ ...rule, rules }] },
      );
      const answer = resultOf(described.call, { kind: "approval", choice: allowSessionId });
      expect(answer.result).toMatchObject({ updatedPermissions: [{ rules }] });
      return approval(described).choices[1]?.words;
    };
    expect(shown("a", "b")).toBe("Read(a), Read(b)");
    expect(shown("a), Read(b")).toBe('Read("a), Read(b")');
    expect(shown("a) · Read(b")).toBe('Read("a) · Read(b")');
    expect(shown('"a), Read(b"')).not.toBe(shown("a), Read(b"));
  });

  test("native tool names and folder paths cannot stand for other updates", () => {
    const suggestions: PermissionUpdate[] = [
      { ...rule, rules: [{ toolName: "Read(a)" }] },
      { type: "addDirectories", directories: ["src · Add folder test"], destination: "session" },
    ];
    const { choices } = approval(describe1("Read", {}, { suggestions }));
    expect(choices[1]?.words).toBe('"Read(a)" · Add folder "src · Add folder test"');
  });

  test("deny, or an answer that does not fit the call, denies with the message and refuses the call, and never throws", () => {
    const { call } = describe1("Bash", input);
    const answers: Answer[] = [
      { kind: "approval", choice: denyId },
      { kind: "approval", choice: allowSessionId },
      { kind: "approval", choice: "banana" },
      { kind: "question", answers: null },
      { kind: "trust", trusted: true },
      null as unknown as Answer,
    ];
    for (const answer of answers) {
      expect(resultOf(call, answer)).toEqual({
        result: { behavior: "deny", message: deniedMessage },
        refused: true,
      });
    }
    expect(() => resultOf(call, undefined as unknown as Answer)).not.toThrow();
  });

  test("a refusal that says what to do instead gives Claude those words as the reason", () => {
    const { call } = describe1("Bash", input);
    const answer: Answer = { kind: "approval", choice: denyId, instead: "Use pnpm" };
    expect(resultOf(call, answer)).toEqual({
      result: {
        behavior: "deny",
        message: "The user denied this action and said what to do instead: Use pnpm",
      },
      refused: true,
    });
  });
});

const questionInput = {
  questions: [
    {
      question: "Which colour?",
      header: "Colour",
      multiSelect: false,
      options: [
        { label: "Red", description: "Warm", preview: "ignored" },
        { label: "Blue", description: "" },
      ],
    },
    {
      question: "Which sizes?",
      header: "",
      multiSelect: true,
      options: [
        { label: "Small", description: "S" },
        { label: "Large", description: "L" },
      ],
    },
  ],
};

function questionsOf(described: ReturnType<typeof describe1>) {
  if (described.details.kind !== "question") throw new Error("expected questions");
  return described.details.questions;
}

describe("the question tool", () => {
  test("each question becomes a question with its options, no preview, and a written answer", () => {
    expect(questionsOf(describe1("AskUserQuestion", questionInput))).toEqual([
      {
        text: "Which colour?",
        header: "Colour",
        multiple: false,
        written: true,
        options: [
          { label: "Red", description: "Warm" },
          { label: "Blue", description: null },
        ],
      },
      {
        text: "Which sizes?",
        header: null,
        multiple: true,
        written: true,
        options: [
          { label: "Small", description: "S" },
          { label: "Large", description: "L" },
        ],
      },
    ]);
  });

  test("a question with no options takes a written answer alone", () => {
    const described = describe1("AskUserQuestion", {
      questions: [{ question: "Why?", header: "", options: [], multiSelect: false }],
    });
    expect(questionsOf(described)[0]).toMatchObject({ options: [], written: true });
    expect(
      resultOf(described.call, {
        kind: "question",
        answers: [{ chosen: [], written: "Because" }],
      }).result,
    ).toMatchObject({ updatedInput: { answers: { "Why?": "Because" } } });
  });

  test("a question input the app could not show is an approval of a tool", () => {
    for (const input of [
      {},
      { questions: [] },
      { questions: "none" },
      { questions: [{ question: "", options: [] }] },
      { questions: [{ question: "Q?", options: "none" }] },
      { questions: [{ question: "Q?", options: [{ label: "", description: "" }] }] },
      { questions: [{ question: "Q?", options: [{ label: 3 }] }] },
      { questions: Array.from({ length: 9 }, () => ({ question: "Q?", options: [] })) },
      {
        questions: [
          {
            question: "Q?",
            options: Array.from({ length: 17 }, (_, index) => ({ label: `o${index}` })),
          },
        ],
      },
    ]) {
      const described = describe1("AskUserQuestion", input);
      expect(described.details.kind).toBe("approval");
      expect(described.call.kind).toBe("approval");
    }
  });

  test("long texts are cut to their limits, and a cut label still answers with the original", () => {
    const long = "L".repeat(500);
    const described = describe1("AskUserQuestion", {
      questions: [
        {
          question: "Q".repeat(9000),
          header: "H".repeat(300),
          multiSelect: false,
          options: [
            { label: long, description: "" },
            { label: `${long}-another`, description: "" },
            { label: "Plain", description: "" },
          ],
        },
      ],
    });
    const [question] = questionsOf(described);
    expect(Array.from(question?.text ?? "")).toHaveLength(maxQuestionTextLength);
    expect(Array.from(question?.header ?? "")).toHaveLength(maxQuestionHeaderLength);
    const labels = question?.options.map((option) => option.label) ?? [];
    expect(new Set(labels).size).toBe(3);
    for (const label of labels) {
      expect(Array.from(label).length).toBeLessThanOrEqual(maxOptionLabelLength);
    }
    const { result } = resultOf(described.call, {
      kind: "question",
      answers: [{ chosen: [labels[1] as string], written: null }],
    });
    expect(result).toMatchObject({
      behavior: "allow",
      updatedInput: { answers: { ["Q".repeat(9000)]: `${long}-another` } },
    });
  });

  test("labels that are the same are told apart, and each answers with its own", () => {
    const described = describe1("AskUserQuestion", {
      questions: [
        {
          question: "Q?",
          header: "",
          multiSelect: true,
          options: [
            { label: "Same", description: "" },
            { label: "Same", description: "" },
          ],
        },
      ],
    });
    const labels = questionsOf(described)[0]?.options.map((option) => option.label) ?? [];
    expect(labels).toEqual(["Same", "Same (2)"]);
    expect(
      resultOf(described.call, {
        kind: "question",
        answers: [{ chosen: ["Same (2)"], written: null }],
      }).result,
    ).toMatchObject({ updatedInput: { answers: { "Q?": "Same" } } });
  });

  test("repeated question text cannot overwrite an answer under a different header", () => {
    const options = [{ label: "TypeScript" }, { label: "Python" }];
    const questions = ["Frontend", "Backend"].map((header) => ({
      header,
      question: "Which language?",
      options,
    }));
    const described = describeCall("AskUserQuestion", { questions }, {}, files(), plainText);
    if ("call" in described) {
      expect(
        resultOf(described.call, {
          kind: "question",
          answers: options.map(({ label }) => ({ chosen: [label], written: null })),
        }).result.behavior,
      ).toBe("deny");
    }
    expect(described).toMatchObject({ denial: expect.stringContaining("rephrase") });
  });

  test("an answer is allowed with the input and one answer for each question, keyed by its text", () => {
    const { call } = describe1("AskUserQuestion", questionInput);
    const { result, refused } = resultOf(call, {
      kind: "question",
      answers: [
        { chosen: ["Blue"], written: null },
        { chosen: ["Large", "Small"], written: "Medium" },
      ],
    });
    expect(result).toEqual({
      behavior: "allow",
      updatedInput: {
        ...questionInput,
        answers: { "Which colour?": "Blue", "Which sizes?": "Large, Small, Medium" },
      },
    });
    expect(refused).toBe(false);
  });

  test("a written answer alone is the answer, and the input's own answers are replaced", () => {
    const { call } = describe1("AskUserQuestion", { ...questionInput, answers: { old: "x" } });
    const { result } = resultOf(call, {
      kind: "question",
      answers: [
        { chosen: [], written: "Green" },
        { chosen: ["Small"], written: null },
      ],
    });
    expect(result).toMatchObject({
      updatedInput: { answers: { "Which colour?": "Green", "Which sizes?": "Small" } },
    });
    expect(JSON.stringify(result)).not.toContain('"old"');
  });

  test("a dismissal, or an answer that does not fit the questions, denies with the dismissal message and refuses the call, and never throws", () => {
    const { call } = describe1("AskUserQuestion", questionInput);
    const answers: Answer[] = [
      { kind: "question", answers: null },
      { kind: "approval", choice: allowOnceId },
      { kind: "question", answers: [{ chosen: ["Blue"], written: null }] },
      {
        kind: "question",
        answers: [
          { chosen: ["Purple"], written: null },
          { chosen: ["Small"], written: null },
        ],
      },
      {
        kind: "question",
        answers: [
          { chosen: [], written: null },
          { chosen: ["Small"], written: null },
        ],
      },
    ];
    for (const answer of answers) {
      expect(resultOf(call, answer)).toEqual({
        result: { behavior: "deny", message: dismissedMessage },
        refused: true,
      });
    }
    expect(() =>
      resultOf(call, { kind: "question", answers: undefined } as unknown as Answer),
    ).not.toThrow();
  });
});

describe("switching the mode", () => {
  const answered = (message: string) =>
    Object.assign(new Error(message), { errorClass: "control_request_failed" });
  const transport = Object.assign(new Error("Write failed"), { errorClass: "transport" });

  test.each<
    [
      string,
      [Parameters<typeof switchOutcome>[0], Parameters<typeof switchOutcome>[1], boolean],
      ReturnType<typeof switchOutcome>,
    ]
  >([
    [
      "a reply that names the mode asked for",
      ["accept-edits", { ok: true, response: { mode: "acceptEdits" } }, true],
      { outcome: "switched" },
    ],
    [
      "a reply of manual for ask",
      ["ask", { ok: true, response: { mode: "manual" } }, true],
      { outcome: "switched" },
    ],
    [
      "a reply with no response",
      ["auto", { ok: true, response: undefined }, true],
      { outcome: "switched" },
    ],
    ["a reply with no mode", ["auto", { ok: true, response: {} }, true], { outcome: "switched" }],
    [
      "a reply that names another mode",
      ["auto", { ok: true, response: { mode: "default" } }, true],
      {
        outcome: "refused",
        text: 'Claude Code would not switch to the mode auto: it runs in its mode "default".',
      },
    ],
    [
      "an error answer from Claude Code",
      ["full-access", { ok: false, error: answered("Bypass is off") }, true],
      { outcome: "refused", text: "Bypass is off" },
    ],
    [
      "an error answer from Claude Code once the process is not seen alive",
      ["full-access", { ok: false, error: answered("Bypass is off") }, false],
      { outcome: "refused", text: "Bypass is off" },
    ],
    [
      "an empty error answer",
      ["auto", { ok: false, error: answered("") }, true],
      { outcome: "refused", text: "Claude Code would not switch to the mode auto." },
    ],
    [
      "an SDK failure while the process lives",
      [
        "full-access",
        { ok: false, error: new Error("Query closed before response received") },
        true,
      ],
      {
        outcome: "failed",
        text: 'Claude Code could not switch to the mode full-access: "Query closed before response received".',
      },
    ],
    [
      "a failure that is plain text",
      ["auto", { ok: false, error: "plain text" }, true],
      { outcome: "failed", text: 'Claude Code could not switch to the mode auto: "plain text".' },
    ],
    [
      "a failure with no text",
      ["auto", { ok: false, error: new Error("") }, true],
      { outcome: "failed", text: "Claude Code could not switch to the mode auto." },
    ],
    [
      "an error of another class",
      ["auto", { ok: false, error: transport }, true],
      { outcome: "failed", text: 'Claude Code could not switch to the mode auto: "Write failed".' },
    ],
    [
      "a rejection after the process ended",
      ["full-access", { ok: false, error: new Error("Bypass is off") }, false],
      {
        outcome: "failed",
        text: "Claude Code ended before it could switch to the mode full-access.",
      },
    ],
  ])("%s gives its outcome", (_name, args, outcome) => {
    expect(switchOutcome(...args, plainText)).toEqual(outcome);
  });

  test("a long error text is cut", () => {
    const refused = switchOutcome(
      "auto",
      { ok: false, error: answered("e".repeat(5000)) },
      true,
      plainText,
    );
    expect(refused.outcome === "refused" && Array.from(refused.text)).toHaveLength(500);
    const failed = switchOutcome(
      "auto",
      { ok: false, error: new Error("e".repeat(5000)) },
      true,
      plainText,
    );
    expect(failed.outcome === "failed" && Array.from(failed.text).length).toBeLessThan(600);
    expect(failed.outcome === "failed" && failed.text).toContain("e".repeat(499) + "…");
  });
});
