import type { FileChange } from "../diff/model";
import {
  approvalChoices,
  type ClosedRecord,
  type Request,
  type RequestDetails,
} from "../requests/model";
import type { Tool } from "../timeline/model";
import type { ScriptStep } from "./mock";
import { addedFile, hunk, runningTool } from "./sample-tools";

/*
  The mock source's scripted agent. It answers every message with a script, picked by a word in
  the message, and follows every answer to a request with a short reply that depends on it. It
  never answers a request itself.
*/

/** What a reply needs to know about the session it plays in. */
export interface ReplyContext {
  /** Makes the ids of the reply's items unique in the session. */
  prefix: string;
  /** Who writes the reply. */
  author: { author: string; model: string | null };
  /** The folder of the session's project. */
  folder: string;
}

export interface MockAgent {
  /** The script that answers a message. */
  reply(text: string, context: ReplyContext): readonly ScriptStep[];
  /** The steps that follow an answer to a request the script did not follow itself. */
  followUp(record: ClosedRecord, context: ReplyContext): readonly ScriptStep[];
}

/** How long after the message the reply starts. */
export const replyDelay = 500;

const fence = "```";

/**
  An agent message that streams in a few words about every 40ms. It is added with its first
  words, so a reply stopped before it starts leaves no empty message.
*/
function streamMessage(
  id: string,
  text: string,
  context: ReplyContext,
  delay: number,
  steps = 60,
): ScriptStep[] {
  const words = text.match(/\S+\s*|\s+/g) ?? [];
  const per = Math.max(1, Math.ceil(words.length / steps));
  const parts: string[] = [];
  for (let index = 0; index < words.length; index += per) {
    parts.push(words.slice(index, index + per).join(""));
  }
  const [first = "", ...rest] = parts;
  return [
    { delay, add: { id, kind: "agent", ...context.author, text: first, streaming: true } },
    ...rest.map((part) => ({ delay: 40, append: { id, text: part } })),
  ];
}

function think(id: string, text: string, delay: number): ScriptStep[] {
  const [first = "", ...rest] = text.match(/\S+\s*/g) ?? [];
  return [
    { delay, add: { id, kind: "thinking", text: first, streaming: true } },
    ...rest.map((part) => ({ delay: 40, append: { id, text: part } })),
    { delay: 40, finish: id },
  ];
}

/** An agent message that streams in and finishes. */
function say(id: string, text: string, context: ReplyContext, delay = 0, steps?: number) {
  return [
    ...streamMessage(id, text, context, delay, steps),
    { delay: 40, finish: id },
  ] satisfies ScriptStep[];
}

/** A tool call that runs, grows its output a line at a time, and is done. */
function runTool(id: string, tool: Tool, output: readonly string[] = []): ScriptStep[] {
  return [
    { delay: 200, add: runningTool(id, tool) },
    ...output.map((line) => ({ delay: 80, append: { id, text: `${line}\n` } })),
    { delay: 300, tool: { id, status: "done", ...(tool.kind === "command" && { exitCode: 0 }) } },
  ];
}

const done: ScriptStep = { delay: 0, state: "done" };

export function steeredReply(text: string, context: ReplyContext): ScriptStep[] {
  return say(`${context.prefix}reply`, `Steered: ${text}`, context, 200);
}

/** How long a compaction runs in the mock, in milliseconds. */
export const compactionDuration = 1200;

export function compactionTurn(
  context: ReplyContext,
  tokensBefore: number | null,
  tokensAfter: number | null,
): ScriptStep[] {
  const id = `${context.prefix}compaction`;
  const fields = { id, kind: "compaction", automatic: false, tokensBefore } as const;
  return [
    { delay: 300, add: { ...fields, status: "running", tokensAfter: null } },
    { delay: compactionDuration, add: { ...fields, status: "done", tokensAfter } },
    done,
  ];
}

const allowOrDeny = approvalChoices([
  { id: "once", label: "Approve once", allows: true },
  { id: "session", label: "Approve for session", allows: true },
  { id: "deny", label: "Deny", allows: false },
]);

const testCommand = "pnpm test --filter @whaleshark/web";

const testOutput = [
  " RUN  v4.1.0 apps/web",
  " ✓ src/sessions/mock.test.ts (24 tests) 41ms",
  " ✓ src/timeline/merge.test.ts (9 tests) 6ms",
  " ✓ src/diff/model.test.ts (7 tests) 4ms",
  "",
  " Test Files  3 passed (3)",
  "      Tests  40 passed (40)",
];

const twoFileEdit: readonly FileChange[] = [
  {
    change: "modified",
    path: "apps/web/src/sessions/retry.ts",
    binary: false,
    hunks: [
      hunk(8, 8, [
        " export function retryDelay(attempt: number): number {",
        "-  return 2000;",
        "+  const base = Math.min(30_000, 500 * 2 ** attempt);",
        "+  return base / 2 + Math.random() * (base / 2);",
        " }",
      ]),
    ],
  },
  addedFile("apps/web/src/sessions/retry.test.ts", [
    'import { expect, test } from "vite-plus/test";',
    'import { retryDelay } from "./retry";',
    "",
    'test("the delay grows and stays under the cap", () => {',
    "  expect(retryDelay(0)).toBeLessThanOrEqual(500);",
    "  expect(retryDelay(20)).toBeLessThanOrEqual(30_000);",
    "});",
  ]),
];

/** The tool call an approval is for, once it runs or is declined. */
function approvedTool(details: RequestDetails & { kind: "approval" }): Tool {
  const { subject } = details;
  switch (subject.kind) {
    case "command":
      return { kind: "command", command: subject.command, output: null, exitCode: null };
    case "edit":
      return { kind: "edit", changes: subject.changes };
    case "tool":
      return {
        kind: "other",
        name: subject.name,
        summary: null,
        input: subject.input,
        output: null,
      };
  }
}

/** The short reply that follows an answer, and the session done. */
export function followUp(record: ClosedRecord, context: ReplyContext): ScriptStep[] {
  const id = (name: string) => `${context.prefix}${name}`;
  const { details } = record;
  switch (record.outcome) {
    case "answered":
      break;
    case "declined":
      return [
        ...say(
          id("f-reply"),
          "You declined to give the secret, so I left that step out.",
          context,
          300,
        ),
        done,
      ];
    case "dismissed":
      return [
        ...say(
          id("f-reply"),
          "You dismissed the questions, so I will go on with what I judge best and say what I chose.",
          context,
          300,
        ),
        done,
      ];
  }
  if (record.details.kind === "approval" && "choice" in record) {
    const tool = approvedTool(record.details);
    const what = tool.kind === "edit" ? "edit" : tool.kind === "command" ? "command" : "tool";
    if (!record.choice.allows) {
      return [
        {
          delay: 200,
          add: { id: id("f-tool"), kind: "tool", tool, status: "declined", duration: null },
        },
        ...say(
          id("f-reply"),
          `You denied the ${what}, so it was not run. Nothing changed.`,
          context,
          200,
        ),
        done,
      ];
    }
    const output = tool.kind === "command" ? testOutput : tool.kind === "other" ? ["ok"] : [];
    const result =
      tool.kind === "edit"
        ? "The edit is in. The retry delay now grows with each attempt, with jitter, up to 30 seconds."
        : tool.kind === "command"
          ? "The command ran and every test passed."
          : `${tool.kind === "other" ? tool.name : "The tool"} ran and reported no problems.`;
    return [
      ...runTool(id("f-tool"), tool, output),
      ...say(id("f-reply"), result, context, 200),
      done,
    ];
  }
  if (record.details.kind === "question" && "answers" in record) {
    const lines = record.details.questions.map((question, index) => {
      const answer = record.answers[index];
      const parts = [...(answer?.chosen ?? [])];
      if (answer?.written) parts.push(`"${answer.written}"`);
      return `- **${question.text}** ${parts.length > 0 ? parts.join(", ") : "No answer"}`;
    });
    return [
      ...say(
        id("f-reply"),
        `Thanks. Your answers:\n\n${lines.join("\n")}\n\nI will go on with those.`,
        context,
        300,
      ),
      done,
    ];
  }
  if (details.kind === "secret") {
    return [
      ...say(
        id("f-reply"),
        "Thanks, I received the secret and used it for this step. I did not write it anywhere.",
        context,
        300,
      ),
      done,
    ];
  }
  if (record.details.kind === "trust" && "trusted" in record) {
    const text = record.trusted
      ? `You trusted \`${record.details.folder}\`. I will read its settings and run its scripts.`
      : `You chose not to trust \`${record.details.folder}\`. I will leave its settings and scripts alone.`;
    return [...say(id("f-reply"), text, context, 300), done];
  }
  return [done];
}

/** A request the script asks, after a short message that leads up to it. */
function asking(intro: string, request: Request, context: ReplyContext): ScriptStep[] {
  return [
    ...say(`${context.prefix}intro`, intro, context, replyDelay, 12),
    { delay: 300, ask: request },
  ];
}

const defaultReply = `I had a look at how the reconnect loop decides when to try again. The delay is fixed, so a server that is down for a while gets a request every two seconds from every client.

${fence}ts
export function nextDelay(attempt: number): number {
  const base = Math.min(30_000, 500 * 2 ** attempt);
  return base / 2 + Math.random() * (base / 2);
}
${fence}

With this, the delay doubles on each attempt up to 30 seconds, and the jitter spreads clients out.`;

const defaultThinking =
  "The user wants the reconnect loop to back off. **First** I will read how the delay is worked out, then run the tests.";

const closing =
  "The tests pass with the new delay. I left the maximum as a constant for now, since nothing else needs to change it.";

function defaultScript(context: ReplyContext): ScriptStep[] {
  const id = (name: string) => `${context.prefix}${name}`;
  return [
    ...think(id("t1"), defaultThinking, replyDelay),
    ...say(id("a1"), defaultReply, context, 200),
    ...runTool(id("r1"), {
      kind: "read",
      path: "apps/web/src/sessions/retry.ts",
      lines: { first: 1, last: 40 },
    }),
    ...runTool(
      id("c1"),
      { kind: "command", command: testCommand, output: "", exitCode: null },
      testOutput,
    ),
    ...say(id("a2"), closing, context, 200),
    done,
  ];
}

const sectionTopics = [
  "The reconnect loop",
  "Forwarded ports",
  "Keepalives",
  "Backoff and jitter",
  "Errors the user sees",
  "Tests",
  "What is left",
];

/** A reply of about 3,000 words, with headings, lists and several code blocks. */
export function longReply(): string {
  const parts: string[] = ["# A long look at the tunnel", ""];
  for (const [index, topic] of sectionTopics.entries()) {
    parts.push(`## ${topic}`, "");
    for (let paragraph = 0; paragraph < 4; paragraph++) {
      parts.push(
        `${topic} came up in part ${index + 1} of the review. The code works in the common case, but each path that ends early leaves something behind: a listener that is never closed, a timer that keeps firing, or a port that stays bound until the process exits. I traced each path from where the socket is opened to where it is released, and wrote down what is still held at every return. Paragraph ${paragraph + 1} of this part sums up what I found and what I would change, so it can be read on its own.`,
        "",
      );
    }
    parts.push(
      "- Every early return releases what it opened.",
      "- Every timer is cleared on the path that ends it.",
      "- Every error names what failed and what to do next.",
      "",
    );
    parts.push(
      `${fence}ts`,
      `export async function step${index + 1}(tunnel: Tunnel): Promise<void> {`,
      "  const port = await tunnel.ports.reserve();",
      "  try {",
      "    await tunnel.forward(port);",
      "  } finally {",
      "    await tunnel.ports.release(port);",
      "  }",
      "}",
      fence,
      "",
    );
  }
  return parts.join("\n");
}

/** The scripts, by the word that picks each, in the order they are tried. */
const scripts: ReadonlyArray<
  readonly [word: string, script: (context: ReplyContext) => ScriptStep[]]
> = [
  [
    "approval",
    (context) =>
      asking(
        "I need to run the test suite to check the change.",
        {
          id: `${context.prefix}request`,
          kind: "approval",
          title: "Run a command",
          reason: "The tests show whether the change works.",
          subject: { kind: "command", command: testCommand },
          choices: allowOrDeny,
        },
        context,
      ),
  ],
  [
    "edit",
    (context) =>
      asking(
        "I have an edit ready for two files.",
        {
          id: `${context.prefix}request`,
          kind: "approval",
          title: "Edit 2 files",
          reason: null,
          subject: { kind: "edit", changes: twoFileEdit },
          choices: allowOrDeny,
        },
        context,
      ),
  ],
  [
    "question",
    (context) =>
      asking(
        "Before I start, I have two questions.",
        {
          id: `${context.prefix}request`,
          kind: "question",
          questions: [
            {
              header: "Scope",
              text: "Which part should I start with?",
              multiple: false,
              written: true,
              options: [
                { label: "The reconnect loop", description: "Where the retry delay is decided." },
                { label: "Forwarded ports", description: "Where stale ports are released." },
                { label: "Both", description: null },
              ],
            },
            {
              header: "Checks",
              text: "Which checks should I run when I am done?",
              multiple: true,
              written: false,
              options: [
                { label: "Unit tests", description: "The package's test suite." },
                { label: "Type check", description: null },
                { label: "Lint", description: null },
              ],
            },
          ],
        },
        context,
      ),
  ],
  [
    "tools-message",
    ({ prefix }) => [
      {
        delay: replyDelay,
        add: { id: prefix + "notice", kind: "notice", text: "The **build** passed." },
      },
      done,
    ],
  ],
  ["tools-hold", () => [{ delay: replyDelay, hold: "pnpm build in the background" }, done]],
  ["tools-release", () => [{ delay: replyDelay, hold: null }, done]],
  [
    "secret",
    (context) =>
      asking(
        "The next step talks to the staging server.",
        {
          id: `${context.prefix}request`,
          kind: "secret",
          what: "API key for the staging server",
          why: "To read the server's health checks.",
        },
        context,
      ),
  ],
  [
    "trust",
    (context) =>
      asking(
        "This project has its own agent settings and scripts.",
        {
          id: `${context.prefix}request`,
          kind: "trust",
          folder: context.folder,
          why: "Its settings and scripts run only in a folder you trust.",
        },
        context,
      ),
  ],
  [
    "fail",
    (context) => {
      const id = `${context.prefix}a1`;
      return [
        ...streamMessage(
          id,
          "I started on the change and was reading the tunnel code when",
          context,
          replyDelay,
          10,
        ),
        { delay: 200, finish: id },
        {
          delay: 0,
          add: {
            id: `${context.prefix}end`,
            kind: "turn-end",
            outcome: "failed",
            error: "The agent process exited with code 1: connection to the model was reset.",
          },
        },
        { delay: 0, state: "error" },
      ];
    },
  ],
  [
    "long",
    (context) => [...say(`${context.prefix}a1`, longReply(), context, replyDelay, 300), done],
  ],
];

/** The word that picks a message's script, or null for the default script. */
export function scriptWord(text: string): string | null {
  for (const [word] of scripts) {
    if (new RegExp(`\\b${word}\\b`, "i").test(text)) return word;
  }
  return null;
}

/** The scripted agent the mock source uses unless a test gives its own. */
export const mockAgent: MockAgent = {
  reply(text, context) {
    const word = scriptWord(text);
    const script = scripts.find(([candidate]) => candidate === word)?.[1] ?? defaultScript;
    return script(context);
  },
  followUp,
};
