import { describe, expect, test } from "vite-plus/test";
import {
  maxAgentTextLength,
  maxChoiceLabelLength,
  maxCommandDescriptionLength,
  maxCommandHintLength,
  maxModelDescriptionLength,
  maxModelNameLength,
  maxNoticeLength,
  maxOptionDescriptionLength,
  maxOptionLabelLength,
  maxQuestionHeaderLength,
  maxQuestionTextLength,
  maxRequestReasonLength,
  maxRequestTitleLength,
  subagentLimits,
  type ItemContent,
} from "@whaleshark/protocol";
import type { AcpHooks } from "./acp-hooks.ts";
import { formOf } from "./acp-forms.ts";
import { AcpMapping, promptAnswerEnd } from "./acp-mapping.ts";
import { modelOptions } from "./acp-models.ts";
import { AcpRequests } from "./acp-requests.ts";
import type { AdapterEvent } from "./adapter.ts";
import { antigravity } from "./antigravity.ts";
import { claudeCodeCommand } from "./claude-code-commands.ts";
import { ClaudeCodeMapping } from "./claude-code-mapping.ts";
import { claudeCodeModel } from "./claude-code-models.ts";
import { describeCall, modeMismatch, switchOutcome } from "./claude-code-permissions.ts";
import { ClaudeCodeTasks } from "./claude-code-tasks.ts";
import { TextCleaner } from "./clean-text.ts";
import { readSkills } from "./codex-input.ts";
import { CodexMapping } from "./codex-mapping.ts";
import { readModel } from "./codex-models.ts";
import { modeError } from "./codex-modes.ts";
import { codexPrompt } from "./codex-prompts.ts";
import { CodexAnswerError, commandApproval } from "./codex-rpc.ts";
import { copilot } from "./copilot.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { grok } from "./grok.ts";
import { maxOtherStringLength } from "./item-size.ts";
import { openCodeCommands } from "./opencode-input.ts";
import { OpenCodeTurn } from "./opencode-mapping.ts";
import { nameProviders, openCodeModels } from "./opencode-models.ts";
import { approval, formDetails } from "./opencode-requests.ts";
import { piCommands } from "./pi-commands.ts";
import { PiDialogs } from "./pi-dialogs.ts";
import { piModels } from "./pi-models.ts";
import { PiRpc } from "./pi-rpc.ts";
import { PiTurn } from "./pi-turn.ts";
import { TestClock } from "./test-sessions.ts";

const long = "head7f3a" + "0c9e5b1d".repeat(12);
const broken = "first-4c1f9e\nsecond-8b2d7a";
const parts = [long.slice(0, 8), ...broken.split("\n")];
const holdsPart = (value: unknown) => parts.some((part) => JSON.stringify(value).includes(part));

type Show = (text: string, clean: TextCleaner) => unknown;
type Row = [kind: string, limit: number, show: Show];

/**
 * Checks each row with a secret that the limit cuts through and with one on two lines, and that
 * the same texts would show a part of it to an adapter that was handed no secret.
 */
function check(rows: Row[]) {
  test.each(rows)("%s", (_kind, limit, show) => {
    const secrets = new GivenSecrets();
    for (const text of ["x".repeat(limit - 60) + long, `The value ${broken} is shown`]) {
      const written = show(text, new TextCleaner(secrets));
      expect(holdsPart(written)).toBe(true);
      expect(JSON.stringify(written)).not.toContain(long);
    }
    secrets.add(1, long);
    secrets.add(1, broken);
    for (const text of ["x".repeat(limit - 60) + long, `The value ${broken} is shown`]) {
      const shown = secrets.scrubContent(show(text, new TextCleaner(secrets)) as ItemContent);
      expect(holdsPart(shown)).toBe(false);
      expect(JSON.stringify(shown)).toMatch(/x{20}|\[secret\]/);
    }
  });
}

function collected(run: (sink: ReturnType<typeof sinkOf>) => void, clean: TextCleaner) {
  const sink = sinkOf(clean);
  run(sink);
  return sink.seen;
}

function sinkOf(clean: TextCleaner) {
  const seen: unknown[] = [];
  return {
    seen,
    clean,
    report: (event: AdapterEvent) => void seen.push(event),
    log: (line: string) => void seen.push(line),
    drop: (reason: string) => void seen.push(reason),
  };
}

describe("Claude Code", () => {
  const files = { folder: "/project", exists: () => false };
  const mapped = (message: unknown, clean: TextCleaner) =>
    collected((sink) => {
      const mapping = new ClaudeCodeMapping({
        ...sink,
        init: () => undefined,
        startupFailed: () => {},
        consumed: () => {},
        commands: () => {},
        compactionStarting: () => {},
        compactionEnded: () => {},
      });
      mapping.message(message);
    }, clean);
  const task = (send: (tasks: ClaudeCodeTasks) => void, clean: TextCleaner) =>
    collected((sink) => send(new ClaudeCodeTasks(sink.report, clean, new TestClock())), clean);
  const started = { task_id: "task", subtype: "task_started", task_type: "local_agent" };
  const ended = { task_id: "task", subtype: "task_notification" };
  const denied = (message: string) =>
    Object.assign(new Error(message), { errorClass: "control_request_failed" });
  const asked = (question: object, clean: TextCleaner) =>
    describeCall("AskUserQuestion", { questions: [question] }, {}, files, clean).details;
  const question = { question: "Which?", header: "", multiSelect: false, options: [] };
  check([
    [
      "command description",
      maxCommandDescriptionLength,
      (text, clean) => claudeCodeCommand({ name: "a", description: text, argumentHint: "" }, clean),
    ],
    [
      "command hint",
      maxCommandHintLength,
      (text, clean) => claudeCodeCommand({ name: "a", description: "", argumentHint: text }, clean),
    ],
    [
      "model name",
      maxModelNameLength,
      (text, clean) =>
        claudeCodeModel({ value: "a", displayName: text, description: "" }, false, clean),
    ],
    [
      "request title",
      maxRequestTitleLength,
      (text, clean) => describeCall("Other", {}, { title: text }, files, clean).details,
    ],
    [
      "request reason",
      maxRequestReasonLength,
      (text, clean) => describeCall("Other", {}, { decisionReason: text }, files, clean).details,
    ],
    [
      "option label",
      maxOptionLabelLength,
      (text, clean) => asked({ ...question, options: [{ label: text, description: "" }] }, clean),
    ],
    [
      "question",
      maxQuestionTextLength,
      (text, clean) => asked({ ...question, question: text }, clean),
    ],
    [
      "refused mode",
      500,
      (text, clean) => switchOutcome("auto", { ok: false, error: denied(text) }, true, clean),
    ],
    ["reported mode", 64, (text, clean) => modeMismatch("auto", text, clean)],
    [
      "tool input",
      maxOtherStringLength,
      (text, clean) =>
        mapped(
          {
            type: "assistant",
            parent_tool_use_id: null,
            message: {
              id: "message",
              model: "model",
              content: [{ type: "tool_use", id: "tool", name: "Other", input: { value: text } }],
            },
          },
          clean,
        ),
    ],
    [
      "subagent description",
      subagentLimits.description,
      (text, clean) =>
        task((tasks) => tasks.message({ ...started, description: text }, true, false), clean),
    ],
    [
      "subagent result",
      subagentLimits.result,
      (text, clean) =>
        task((tasks) => {
          tasks.message({ ...started, description: "Check" }, true, false);
          tasks.message({ ...ended, status: "completed", summary: text }, true, false);
        }, clean),
    ],
  ]);
});

describe("Codex", () => {
  const mapped = (send: (mapping: CodexMapping) => void, clean: TextCleaner) =>
    collected((sink) => {
      const mapping = new CodexMapping(sink);
      mapping.threadOpened("thread", "model");
      mapping.turnStarting();
      mapping.turnStarted("turn");
      send(mapping);
    }, clean);
  const scope = { threadId: "thread", turnId: "turn" };
  const browserStep = (text: string, clean: TextCleaner) =>
    mapped(
      (mapping) =>
        mapping.notification("item/completed", {
          ...scope,
          item: {
            id: "browser",
            type: "agentMessage",
            text: `::browser-complete{title=${JSON.stringify(text)}}`,
          },
        }),
      clean,
    );

  test.each([" leading", "trailing\n"])("a browser title keeps %j whole for cleaning", (value) => {
    const secrets = new GivenSecrets();
    secrets.add(1, value);
    const shown = browserStep(value, new TextCleaner(secrets));
    expect(shown).toMatchObject([{ content: { tool: { summary: "[secret]" } } }]);
  });

  test("padding does not take up the space for a browser title", () => {
    const shown = browserStep(" ".repeat(200) + "Read the map  ", new TextCleaner());
    expect(shown).toMatchObject([{ content: { tool: { summary: "Read the map" } } }]);
  });

  check([
    [
      "command description",
      maxCommandDescriptionLength,
      (text, clean) =>
        readSkills(
          {
            data: [
              { cwd: "/", skills: [{ name: "a", path: "/a", description: text, enabled: true }] },
            ],
          },
          "/",
          clean,
          () => {},
        ).commands,
    ],
    [
      "model description",
      maxModelDescriptionLength,
      (text, clean) => readModel({ model: "a", description: text }, clean),
    ],
    [
      "refused mode",
      maxAgentTextLength,
      (text, clean) =>
        modeError(new CodexAnswerError("sandbox not allowed " + text, -32600), clean),
    ],
    [
      "tool input",
      maxOtherStringLength,
      (text, clean) =>
        mapped(
          (mapping) =>
            mapping.notification("item/started", {
              ...scope,
              item: {
                id: "tool",
                type: "dynamicToolCall",
                tool: "other",
                status: "inProgress",
                arguments: { value: text },
              },
            }),
          clean,
        ),
    ],
    ["browser step title", 200, browserStep],
    [
      "turn error",
      maxOtherStringLength,
      (text, clean) =>
        mapped(
          (mapping) =>
            mapping.notification("turn/completed", {
              threadId: "thread",
              turn: { id: "turn", status: "failed", error: { message: text } },
            }),
          clean,
        ),
    ],
    [
      "subagent result",
      subagentLimits.result,
      (text, clean) =>
        mapped((mapping) => {
          const item = {
            id: "spawn",
            type: "collabAgentToolCall",
            tool: "spawnAgent",
            senderThreadId: "thread",
            receiverThreadIds: ["child"],
            prompt: "Look",
            status: "completed",
            agentsStates: {},
          };
          mapping.notification("item/completed", { ...scope, item });
          mapping.notification("turn/started", {
            threadId: "child",
            turn: { id: "run", status: "inProgress" },
          });
          mapping.notification("item/completed", {
            ...scope,
            item: {
              ...item,
              id: "wait",
              tool: "wait",
              agentsStates: { child: { status: "completed", message: text } },
            },
          });
          mapping.notification("turn/completed", {
            threadId: "child",
            turn: { id: "run", status: "completed" },
          });
        }, clean).filter((event) => JSON.stringify(event).includes('"kind":"subagent"')),
    ],
  ]);

  test("a request's reason names no part of a secret with a line break", () => {
    const secrets = new GivenSecrets();
    const show = () =>
      codexPrompt(
        commandApproval,
        { command: "run", reason: `The value ${broken}` },
        false,
        new TextCleaner(secrets),
      );
    expect(holdsPart(show())).toBe(true);
    secrets.add(1, broken);
    expect(show()).toMatchObject({ details: { reason: "The value [secret]" } });
  });
});

describe.each<[string, AcpHooks]>([
  ["Antigravity", antigravity],
  ["Copilot", copilot],
  ["Grok", grok],
])("%s over ACP", (_name, hooks) => {
  function start(sink: ReturnType<typeof sinkOf>) {
    const options = { ...sink, name: hooks.name, verified: () => true, overflow: () => {} };
    const mapping = new AcpMapping(hooks, options);
    const requests = new AcpRequests(options, mapping);
    mapping.setSession("session");
    mapping.beginTurn();
    return { mapping, requests };
  }
  const updated = (update: object, clean: TextCleaner) =>
    collected((sink) => start(sink).mapping.update({ sessionId: "session", update }), clean);
  const asked = (toolCall: object, name: string, clean: TextCleaner) =>
    collected((sink) => {
      const options = [
        { kind: "allow_once", optionId: "yes", name },
        { kind: "allow_once", optionId: "now", name: "Now" },
        { kind: "reject_once", optionId: "no", name: "No" },
      ];
      void start(sink).requests.permission(
        1,
        {
          sessionId: "session",
          toolCall: {
            toolCallId: "tool",
            kind: "execute",
            rawInput: { command: "run" },
            ...toolCall,
          },
          options,
        },
        false,
        false,
        false,
      );
    }, clean);
  const form = (message: string, property: object, clean: TextCleaner) =>
    formOf(
      {
        mode: "form",
        message,
        requestedSchema: { type: "object", properties: { field: { type: "string", ...property } } },
      },
      clean,
    )?.details;
  check([
    [
      "model name",
      maxModelNameLength,
      (text, clean) =>
        modelOptions(
          {
            configOptions: [
              {
                id: "model",
                category: "model",
                type: "select",
                currentValue: "a",
                options: [{ value: "a", name: text }],
              },
            ],
          },
          clean,
        ),
    ],
    [
      "turn error",
      2000,
      (text, clean) =>
        promptAnswerEnd(hooks.name, { error: { code: -32603, message: text } }, clean, () => {}),
    ],
    ["request title", maxRequestTitleLength, (text, clean) => asked({ title: text }, "Yes", clean)],
    ["choice label", maxChoiceLabelLength, (text, clean) => asked({ title: "Run" }, text, clean)],
    ["form message", maxQuestionTextLength, (text, clean) => form(text, {}, clean)],
    [
      "form heading when the field fills the question",
      maxQuestionHeaderLength,
      (text, clean) => {
        const title = "x".repeat(maxQuestionTextLength);
        const full = form(text, { title }, clean);
        expect(full?.questions[0]).toMatchObject({
          text: title,
          header: clean.cut(text, maxQuestionHeaderLength),
        });
        expect(form(text, { title: "Choice" }, clean)?.questions[0]).toMatchObject({
          text: `${clean.whole(text)}\nChoice`,
          header: null,
        });
        return full;
      },
    ],
    [
      "tool input",
      maxOtherStringLength,
      (text, clean) =>
        updated(
          {
            sessionUpdate: "tool_call",
            toolCallId: "tool",
            title: "Other",
            kind: "other",
            rawInput: { value: text },
          },
          clean,
        ),
    ],
    [
      "notice",
      maxNoticeLength,
      (text, clean) => collected((sink) => start(sink).mapping.notice(text), clean),
    ],
  ]);
});

describe("OpenCode", () => {
  const mapped = (events: [string, object][], clean: TextCleaner) =>
    collected((sink) => {
      const turn = new OpenCodeTurn(sink);
      for (const [type, data] of events)
        turn.event("session." + type, { sessionID: "ses_1", ...data });
    }, clean);
  const model = { id: "a", providerID: "test", name: "A", variants: [], capabilities: {} };
  const call = { assistantMessageID: "msg_1", id: "call", executed: true };
  const field = { key: "field", type: "string", options: [{ label: "One", value: "one" }] };
  const form = (extra: object, clean: TextCleaner) =>
    formDetails(
      { fields: [{ ...field, ...extra }] },
      { kind: "form", key: "key", path: "/session/ses_1/form/one" },
      clean,
    )?.details;
  check([
    [
      "command description",
      maxCommandDescriptionLength,
      (text, clean) =>
        openCodeCommands({ data: [{ name: "a", description: text }] }, clean, () => {}),
    ],
    [
      "command hint",
      maxCommandHintLength,
      (text, clean) => openCodeCommands({ data: [{ name: "a", hint: text }] }, clean, () => {}),
    ],
    [
      "model name",
      maxModelNameLength,
      (text, clean) => openCodeModels([{ ...model, name: text }], null, [], clean),
    ],
    [
      "provider name",
      maxModelNameLength,
      (text, clean) =>
        nameProviders(
          openCodeModels([model], null, [], clean).map((row) => row.model),
          { data: [{ id: "test", name: text }] },
          clean,
        ),
    ],
    [
      "request title",
      maxRequestTitleLength,
      (text, clean) => approval({ action: text, resources: ["file"] }, clean, () => {})?.title,
    ],
    [
      "request reason",
      maxRequestReasonLength,
      (text, clean) =>
        approval({ action: "read", message: text, resources: ["file"] }, clean, () => {}),
    ],
    ["question", maxQuestionTextLength, (text, clean) => form({ description: text }, clean)],
    [
      "option description",
      maxOptionDescriptionLength,
      (text, clean) =>
        form({ options: [{ label: "One", value: "one", description: text }] }, clean),
    ],
    [
      "tool input",
      maxOtherStringLength,
      (text, clean) =>
        mapped(
          [
            ["tool.input.started", { ...call, name: "other" }],
            ["tool.called", { ...call, input: { value: text } }],
          ],
          clean,
        ),
    ],
    [
      "turn error",
      2000,
      (text, clean) =>
        mapped([["execution.failed", { error: { type: "unknown", message: text } }]], clean),
    ],
    [
      "compaction error",
      2000,
      (text, clean) =>
        collected((sink) => {
          const turn = new OpenCodeTurn(sink);
          turn.compactions.apply("running", undefined, "one");
          turn.compactions.apply("failed", { message: text }, "one");
        }, clean),
    ],
  ]);

  test("an option whose label holds a secret with a line break is offered with it replaced", () => {
    const secrets = new GivenSecrets();
    const show = () =>
      form({ options: [{ label: `Use ${broken}`, value: "one" }] }, new TextCleaner(secrets));
    expect(show()).toBeUndefined();
    secrets.add(1, broken);
    expect(show()).toMatchObject({ questions: [{ options: [{ label: "Use [secret]" }] }] });
  });
});

describe("Pi", () => {
  const model = { provider: "test", id: "a", reasoning: false };
  const turn = (event: Record<string, unknown>, clean: TextCleaner) =>
    collected((sink) => {
      const turn = new PiTurn(1, sink);
      turn.event(event);
      sink.seen.push(turn.end(false));
    }, clean);
  const dialog = (record: Record<string, unknown>, clean: TextCleaner) =>
    collected((sink) => {
      const clock = new TestClock();
      const rpc = new PiRpc({ write: () => true } as never, clock, () => {});
      new PiDialogs(rpc, clock, sink).receive({ id: "one", ...record }, true, clock.now());
    }, clean);
  check([
    [
      "command description",
      maxCommandDescriptionLength,
      (text, clean) => piCommands([{ name: "a", description: text }], clean, () => {})?.commands,
    ],
    [
      "model name",
      maxModelNameLength,
      (text, clean) => piModels([{ ...model, name: text }], {}, [], clean),
    ],
    [
      "option label",
      maxOptionLabelLength,
      (text, clean) => dialog({ method: "select", title: "Pick", options: [text] }, clean),
    ],
    [
      "question",
      maxQuestionTextLength,
      (text, clean) => dialog({ method: "input", title: text }, clean),
    ],
    [
      "turn error",
      2000,
      (text, clean) => turn({ type: "auto_retry_end", success: false, finalError: text }, clean),
    ],
    [
      "notice",
      maxNoticeLength,
      (text, clean) => collected((sink) => void new PiTurn(1, sink).notice(text), clean),
    ],
    [
      "log line",
      256,
      (text, clean) =>
        turn({ type: "extension_error", extensionPath: text, event: "start" }, clean),
    ],
    [
      "tool input",
      maxOtherStringLength,
      (text, clean) =>
        turn(
          {
            type: "tool_execution_start",
            toolCallId: "tool",
            toolName: "other",
            args: { value: text },
          },
          clean,
        ),
    ],
  ]);
});
