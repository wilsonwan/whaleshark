import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import {
  maxOptionLabelLength,
  maxQuestionHeaderLength,
  maxQuestionTextLength,
  maxRequestReasonLength,
  maxRequestTitleLength,
  maxToolNameLength,
  permissionModes,
  requestDetailsSchema,
  type Answer,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import {
  allowOnceId,
  allowSessionId,
  claudeCodeModes,
  denyId,
  deniedMessage,
  describeCall,
  dismissedMessage,
  modeMismatch,
  permissionOptions,
  resultOf,
  settingSourcesFor,
  subagentReason,
  switchOutcome,
  uncheckedReason,
  type CallFiles,
  type CallOptions,
} from "./claude-code-permissions.ts";

const folder = "/work/project";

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

function describe1(
  tool: string,
  input: Record<string, unknown>,
  options: CallOptions = {},
  seen = files(),
) {
  const described = describeCall(tool, input, options, seen);
  expect(requestDetailsSchema.safeParse(described.details).success).toBe(true);
  return described;
}

function approval(described: ReturnType<typeof describe1>) {
  if (described.details.kind !== "approval") throw new Error("expected an approval");
  return described.details;
}

describe("the modes", () => {
  test("each ladder mode gives its Claude Code mode", () => {
    expect(claudeCodeModes).toEqual({
      ask: "default",
      "accept-edits": "acceptEdits",
      auto: "auto",
      "full-access": "bypassPermissions",
    });
    expect(Object.keys(claudeCodeModes)).toEqual([...permissionModes]);
  });

  test("each mode's options keep a host that answers, bypassing allowed and the auto fallback on", () => {
    for (const mode of permissionModes) {
      expect(permissionOptions(mode, true)).toEqual({
        permissionMode: claudeCodeModes[mode],
        allowDangerouslySkipPermissions: true,
        permissionPrompts: "host",
        askWhenAutoModeCannotCheck: true,
        settingSources: ["user", "project", "local"],
      });
    }
  });

  test("a project that is trusted loads three setting sources, and one that is not loads the user's", () => {
    expect(settingSourcesFor(true)).toEqual(["user", "project", "local"]);
    expect(settingSourcesFor(false)).toEqual(["user"]);
    expect(permissionOptions("ask", false).settingSources).toEqual(["user"]);
  });

  test("a reported mode that matches, as `manual` too, gives no text, and any other names the mode", () => {
    expect(modeMismatch("ask", "default")).toBeUndefined();
    expect(modeMismatch("ask", "manual")).toBeUndefined();
    expect(modeMismatch("full-access", "bypassPermissions")).toBeUndefined();
    expect(modeMismatch("auto", "default")).toBe(
      'Claude Code would not run in the mode auto: it started in its mode "default" instead.',
    );
    expect(modeMismatch("auto", undefined)).toBe(
      "Claude Code would not run in the mode auto: it did not say which mode it started in.",
    );
    expect(modeMismatch("ask", 7)).toContain("did not say");
    expect(modeMismatch("ask", "")).toContain("did not say");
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
    expect(approval(describe1("Bash", {}, { title: "" })).title).toBe("Run a command");
    expect(approval(describe1("Bash", {}, { title: "   " })).title).toBe("Run a command");
    const cut = approval(describe1("Bash", {}, { title: "x".repeat(900) })).title;
    expect(Array.from(cut)).toHaveLength(maxRequestTitleLength);
    expect(cut.endsWith("…")).toBe(true);
  });
});

describe("the reason", () => {
  test("is null with no description, reason, subagent or unchecked mark", () => {
    expect(approval(describe1("Bash", {})).reason).toBeNull();
    expect(approval(describe1("Bash", {}, { description: "", decisionReason: "  " })).reason).toBe(
      null,
    );
  });

  test("joins the description and the reason with a blank line, dropping an empty part", () => {
    expect(
      approval(describe1("Bash", {}, { description: "Why one", decisionReason: "Why two" })).reason,
    ).toBe("Why one\n\nWhy two");
    expect(approval(describe1("Bash", {}, { decisionReason: "Why two" })).reason).toBe("Why two");
    expect(
      approval(describe1("Bash", {}, { description: "Why one", decisionReason: "" })).reason,
    ).toBe("Why one");
  });

  test("a call from a subagent starts with the prefix, alone or before the rest", () => {
    expect(approval(describe1("Bash", {}, { agentID: "agent-1" })).reason).toBe(subagentReason);
    expect(subagentReason).toBe("From a subagent.");
    expect(
      approval(describe1("Bash", {}, { agentID: "agent-1", description: "Looks around" })).reason,
    ).toBe("From a subagent. Looks around");
    expect(approval(describe1("Bash", {}, { agentID: "" })).reason).toBeNull();
  });

  test("a call auto mode could not check starts with its prefix, after the subagent's", () => {
    expect(uncheckedReason).toBe("Auto mode could not check this action.");
    expect(approval(describe1("Bash", {}, { autoModeUnchecked: true })).reason).toBe(
      uncheckedReason,
    );
    expect(
      approval(
        describe1("Bash", {}, { autoModeUnchecked: true, agentID: "a", decisionReason: "Because" }),
      ).reason,
    ).toBe(`${subagentReason} ${uncheckedReason} Because`);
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

  test("Edit is one modified change with one hunk of removed lines, then added lines", () => {
    const { subject } = approval(
      describe1("Edit", { file_path: "src/a.ts", old_string: "one\ntwo\n", new_string: "three" }),
    );
    expect(subject).toEqual({
      kind: "edit",
      changesOmitted: 0,
      changes: [
        {
          change: "modified",
          path: "src/a.ts",
          binary: false,
          linesOmitted: 0,
          hunks: [
            {
              oldStart: 0,
              newStart: 0,
              lines: [
                { kind: "removed", text: "one" },
                { kind: "removed", text: "two" },
                { kind: "added", text: "three" },
              ],
            },
          ],
        },
      ],
    });
  });

  test("an empty text gives no line, and a final line break gives no empty last line", () => {
    const { subject } = approval(
      describe1("Edit", { file_path: "a", old_string: "", new_string: "x\n\n" }),
    );
    expect(subject.kind === "edit" && subject.changes[0]?.hunks?.[0]?.lines).toEqual([
      { kind: "added", text: "x" },
      { kind: "added", text: "" },
    ]);
  });

  test("MultiEdit is one hunk for each edit", () => {
    const { subject } = approval(
      describe1("MultiEdit", {
        file_path: "src/a.ts",
        edits: [
          { old_string: "a", new_string: "b" },
          { old_string: "c", new_string: "d" },
          "not an edit",
        ],
      }),
    );
    if (subject.kind !== "edit") throw new Error("expected an edit");
    expect(subject.changes).toHaveLength(1);
    expect(subject.changes[0]?.change).toBe("modified");
    expect(subject.changes[0]?.hunks).toEqual([
      {
        oldStart: 0,
        newStart: 0,
        lines: [
          { kind: "removed", text: "a" },
          { kind: "added", text: "b" },
        ],
      },
      {
        oldStart: 0,
        newStart: 0,
        lines: [
          { kind: "removed", text: "c" },
          { kind: "added", text: "d" },
        ],
      },
      { oldStart: 0, newStart: 0, lines: [] },
    ]);
  });

  test("Write of a file that does not exist is added, with its content as added lines", () => {
    const seen = files();
    const { subject } = approval(
      describe1("Write", { file_path: "src/new.ts", content: "a\nb\n" }, {}, seen),
    );
    expect(subject).toMatchObject({
      kind: "edit",
      changes: [
        {
          change: "added",
          path: "src/new.ts",
          hunks: [
            {
              oldStart: 0,
              newStart: 0,
              lines: [
                { kind: "added", text: "a" },
                { kind: "added", text: "b" },
              ],
            },
          ],
        },
      ],
    });
    expect(seen.asked).toEqual([`${folder}/src/new.ts`]);
  });

  test("Write of a file that exists is modified, and an absolute path is asked as it is", () => {
    const relative = approval(
      describe1(
        "Write",
        { file_path: "src/a.ts", content: "x" },
        {},
        files([`${folder}/src/a.ts`]),
      ),
    ).subject;
    expect(relative.kind === "edit" && relative.changes[0]?.change).toBe("modified");
    const seen = files(["/etc/hosts"]);
    const absolute = approval(
      describe1("Write", { file_path: "/etc/hosts", content: "x" }, {}, seen),
    ).subject;
    expect(absolute.kind === "edit" && absolute.changes[0]?.change).toBe("modified");
    expect(seen.asked).toEqual(["/etc/hosts"]);
  });

  test("any other tool, an MCP tool too, is a tool with its input as JSON", () => {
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
  });

  test("a tool name is cut to its limit, and an empty one is named", () => {
    const { subject } = approval(describe1("t".repeat(500), {}));
    expect(subject.kind === "tool" && Array.from(subject.name)).toHaveLength(maxToolNameLength);
    expect(approval(describe1("", {})).subject).toMatchObject({
      kind: "tool",
      name: "(unnamed tool)",
    });
  });
});

describe("the choices", () => {
  const ids = (options: CallOptions) =>
    approval(describe1("Bash", {}, options)).choices.map((choice) => choice.id);

  test("a call with suggestions offers all three, in order, with their labels", () => {
    const { choices } = approval(describe1("Bash", {}, { suggestions: [rule] }));
    expect(choices).toEqual([
      { id: "allow-once", label: "Allow once", allows: true },
      { id: "allow-session", label: "Allow for this session", allows: true },
      { id: "deny", label: "Deny", allows: false },
    ]);
  });

  test("a call with no suggestions offers no session choice", () => {
    expect(ids({})).toEqual([allowOnceId, denyId]);
    expect(ids({ suggestions: [] })).toEqual([allowOnceId, denyId]);
  });

  test("a call that must not offer a lasting rule offers no session choice", () => {
    expect(ids({ suggestions: [rule], suppressAlwaysAllowRule: true })).toEqual([
      allowOnceId,
      denyId,
    ]);
  });

  test("a call auto mode could not check offers no session choice", () => {
    expect(ids({ suggestions: [rule], autoModeUnchecked: true })).toEqual([allowOnceId, denyId]);
  });

  test("a call whose only suggestion sets the mode offers no session choice", () => {
    expect(ids({ suggestions: [mode] })).toEqual([allowOnceId, denyId]);
  });

  test("a suggestion of a type that is not known is dropped, and with it the session choice", () => {
    const unknown = {
      type: "grantEverything",
      destination: "session",
    } as unknown as PermissionUpdate;
    expect(ids({ suggestions: [unknown] })).toEqual([allowOnceId, denyId]);
    expect(ids({ suggestions: [unknown, rule] })).toEqual([allowOnceId, allowSessionId, denyId]);
  });

  test("a call from a subagent offers the session choice as any other", () => {
    expect(ids({ suggestions: [rule], agentID: "agent-1" })).toEqual([
      allowOnceId,
      allowSessionId,
      denyId,
    ]);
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

  test("allow for this session carries each suggestion with the session as its destination", () => {
    const directories: PermissionUpdate = {
      type: "addDirectories",
      directories: ["/tmp/more"],
      destination: "projectSettings",
    };
    const { call } = describe1("Bash", input, { suggestions: [rule, directories] });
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
  });

  test("allow for this session never hands back an update that sets the mode, or one of an unknown type", () => {
    const unknown = {
      type: "grantEverything",
      destination: "session",
    } as unknown as PermissionUpdate;
    const { call } = describe1("Bash", input, { suggestions: [mode, rule, unknown] });
    const { result } = resultOf(call, { kind: "approval", choice: allowSessionId });
    expect(result).toEqual({
      behavior: "allow",
      updatedInput: input,
      updatedPermissions: [{ ...rule, destination: "session" }],
    });
  });

  test("the suggestions are not changed by the answer", () => {
    const suggestions = [{ ...rule }];
    const { call } = describe1("Bash", input, { suggestions });
    resultOf(call, { kind: "approval", choice: allowSessionId });
    expect(suggestions[0]?.destination).toBe("localSettings");
  });

  test("deny denies with the message and refuses the call", () => {
    const { call } = describe1("Bash", input);
    expect(resultOf(call, { kind: "approval", choice: denyId })).toEqual({
      result: { behavior: "deny", message: "The user denied this action." },
      refused: true,
    });
    expect(deniedMessage).toBe("The user denied this action.");
  });

  test("an answer that does not fit the call denies it, and never throws", () => {
    const { call } = describe1("Bash", input);
    const odd: Answer[] = [
      { kind: "approval", choice: allowSessionId },
      { kind: "approval", choice: "banana" },
      { kind: "question", answers: null },
      { kind: "trust", trusted: true },
    ];
    for (const answer of odd) {
      expect(resultOf(call, answer)).toEqual({
        result: { behavior: "deny", message: deniedMessage },
        refused: true,
      });
    }
    expect(() => resultOf(call, undefined as unknown as Answer)).not.toThrow();
    expect(resultOf(call, null as unknown as Answer).result.behavior).toBe("deny");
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

  test("a dismissal denies with the dismissal message and refuses the call", () => {
    const { call } = describe1("AskUserQuestion", questionInput);
    expect(resultOf(call, { kind: "question", answers: null })).toEqual({
      result: {
        behavior: "deny",
        message: "The user dismissed the questions and did not answer them.",
      },
      refused: true,
    });
    expect(dismissedMessage).toBe("The user dismissed the questions and did not answer them.");
  });

  test("an answer that does not fit the questions denies the call, and never throws", () => {
    const { call } = describe1("AskUserQuestion", questionInput);
    const odd: Answer[] = [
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
    for (const answer of odd) {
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

describe("a request that is too large", () => {
  test("an edit of a very long text is fitted to the item limit, and still a request", () => {
    const content = `${"line of text\n".repeat(120_000)}`;
    const { details } = describe1("Write", { file_path: "big.txt", content });
    const bytes = Buffer.byteLength(JSON.stringify(details));
    expect(bytes).toBeLessThan(1024 * 1024);
    expect(details.kind === "approval" && details.subject.kind).toBe("edit");
    const change =
      details.kind === "approval" && details.subject.kind === "edit"
        ? details.subject.changes[0]
        : undefined;
    expect(change?.linesOmitted).toBeGreaterThan(0);
  });

  test("a call with a text over the limit gives a request that fits the protocol", () => {
    const { details } = describe1(
      "mcp__x__y",
      { text: "z".repeat(300_000) },
      { title: "t".repeat(300) },
    );
    expect(Buffer.byteLength(JSON.stringify(details))).toBeLessThan(1024 * 1024);
  });
});

describe("switchOutcome", () => {
  test("a reply that names the mode asked for, or no mode, is switched", () => {
    expect(
      switchOutcome("accept-edits", { ok: true, response: { mode: "acceptEdits" } }, true),
    ).toEqual({
      outcome: "switched",
    });
    expect(switchOutcome("ask", { ok: true, response: { mode: "manual" } }, true)).toEqual({
      outcome: "switched",
    });
    expect(switchOutcome("auto", { ok: true, response: undefined }, true)).toEqual({
      outcome: "switched",
    });
    expect(switchOutcome("auto", { ok: true, response: {} }, true)).toEqual({
      outcome: "switched",
    });
  });

  test("a reply that names another mode is refused, with a text that names both", () => {
    const outcome = switchOutcome("auto", { ok: true, response: { mode: "default" } }, true);
    expect(outcome).toEqual({
      outcome: "refused",
      text: 'Claude Code would not switch to the mode auto: it runs in its mode "default".',
    });
  });

  const answered = (message: string) =>
    Object.assign(new Error(message), { errorClass: "control_request_failed" });

  test("an error answer from Claude Code is refused with its text, cut", () => {
    expect(
      switchOutcome("full-access", { ok: false, error: answered("Bypass is off") }, true),
    ).toEqual({ outcome: "refused", text: "Bypass is off" });
    expect(switchOutcome("auto", { ok: false, error: answered("") }, true)).toEqual({
      outcome: "refused",
      text: "Claude Code would not switch to the mode auto.",
    });
    const cut = switchOutcome("auto", { ok: false, error: answered("e".repeat(5000)) }, true);
    expect(cut.outcome === "refused" && Array.from(cut.text)).toHaveLength(500);
  });

  test("an error answer from Claude Code is a refusal whether or not the process is seen alive", () => {
    expect(
      switchOutcome("full-access", { ok: false, error: answered("Bypass is off") }, false),
    ).toEqual({ outcome: "refused", text: "Bypass is off" });
  });

  test("an SDK failure while the process lives is failed, with a text that names the mode and quotes the SDK's message, cut", () => {
    expect(
      switchOutcome(
        "full-access",
        { ok: false, error: new Error("Query closed before response received") },
        true,
      ),
    ).toEqual({
      outcome: "failed",
      text: 'Claude Code could not switch to the mode full-access: "Query closed before response received".',
    });
    expect(switchOutcome("auto", { ok: false, error: "plain text" }, true)).toEqual({
      outcome: "failed",
      text: 'Claude Code could not switch to the mode auto: "plain text".',
    });
    expect(switchOutcome("auto", { ok: false, error: new Error("") }, true)).toEqual({
      outcome: "failed",
      text: "Claude Code could not switch to the mode auto.",
    });
    const cut = switchOutcome("auto", { ok: false, error: new Error("e".repeat(5000)) }, true);
    expect(cut.outcome === "failed" && Array.from(cut.text).length).toBeLessThan(600);
    expect(cut.outcome === "failed" && cut.text).toContain("e".repeat(499) + "…");
  });

  test("an error of another class is no refusal", () => {
    const other = Object.assign(new Error("Write failed"), { errorClass: "transport" });
    expect(switchOutcome("auto", { ok: false, error: other }, true).outcome).toBe("failed");
  });

  test("a rejection after the process ended is failed, never a refusal", () => {
    expect(
      switchOutcome("full-access", { ok: false, error: new Error("Bypass is off") }, false),
    ).toEqual({
      outcome: "failed",
      text: "Claude Code ended before it could switch to the mode full-access.",
    });
  });
});
