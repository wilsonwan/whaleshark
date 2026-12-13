import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Interface } from "node:readline/promises";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { acpTexts } from "../apps/server/src/acp-texts.ts";
import { copilot } from "../apps/server/src/copilot.ts";
import { antigravity } from "../apps/server/src/antigravity.ts";
import {
  CallError,
  errorCode,
  maxWrittenLength,
  permissionModes,
  type ApprovalSubject,
  type ClientConnection,
  type ItemContent,
  type SessionState,
  type TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  answerUsageTrust,
  approvalNotes,
  askPerson,
  judge,
  runApprovalChecks,
  grokApprovalEvidence,
} from "./acp-approvals-check.ts";
import {
  configuration,
  configurationNotes,
  permissionMethod,
  permissionObservations,
  type AcpLogged,
} from "./acp-check.ts";
import { CheckView, type RequestItem } from "./claude-code-check.ts";

let seq = 0;
const item = (content: ItemContent): TimelineItem => ({
  ...content,
  id: String(++seq),
  seq,
  rev: seq,
  time: 0,
});
const reply = (text: string) =>
  item({ kind: "agent", text, author: "A", model: null, streaming: false });
const edit = (path: string, status: "done" | "declined" = "done") =>
  item({
    kind: "tool",
    status,
    duration: null,
    tool: {
      kind: "edit",
      changes: [{ path, change: "added", binary: false, linesOmitted: 0, hunks: [] }],
      changesOmitted: 0,
    },
  });
const approval = (
  allows: boolean,
  subject: ApprovalSubject = {
    kind: "tool",
    name: "write",
    input: JSON.stringify({ TargetFile: allows ? "approved.txt" : "denied.txt" }),
  },
): RequestItem => ({
  id: "a",
  seq: ++seq,
  rev: seq,
  time: 0,
  kind: "request",
  request: "r",
  outcome: "answered",
  details: {
    kind: "approval",
    title: "Write",
    reason: null,
    subject,
    choices: [
      { id: "no", label: "Deny", allows: false },
      { id: "yes", label: "Allow", allows: true },
    ],
  },
  choice: { label: allows ? "Allow" : "Deny", allows },
});
const question: RequestItem = {
  id: "q",
  seq: ++seq,
  rev: seq,
  time: 0,
  kind: "request",
  request: "q",
  outcome: "answered",
  details: {
    kind: "question",
    questions: [
      {
        text: "Colour?",
        header: null,
        options: ["Red", "Blue"].map((label) => ({ label, description: null })),
        multiple: false,
        written: false,
      },
    ],
  },
  answers: [{ chosen: ["Blue"], written: null }],
};
test("the usage trust prompt honours the decision only for the temporary project", async () => {
  const ask = vi
    .spyOn(Interface.prototype, "question")
    .mockResolvedValueOnce("no")
    .mockResolvedValueOnce("Y")
    .mockResolvedValueOnce("");
  onTestFinished(() => ask.mockRestore());
  const trust = (path: string) =>
    approval(false, { kind: "tool", name: "trust", input: JSON.stringify({ path }) });
  const decide = (request: RequestItem) =>
    answerUsageTrust(request, "/temporary", new AbortController().signal);
  const child = trust(".");
  if (child.details.kind === "approval") child.details.reason = "From a subagent.";
  for (const item of [child, question, approval(false), trust("../other"), trust("/elsewhere")])
    await expect(decide(item)).rejects.toThrow();
  expect(ask).not.toHaveBeenCalled();
  expect(await decide(trust("."))).toEqual({ kind: "approval", choice: "no" });
  expect(await decide(trust("/temporary"))).toEqual({ kind: "approval", choice: "yes" });
  await expect(decide(trust("."))).rejects.toThrow();
});

const from = (message: Record<string, unknown>): AcpLogged => ({
  session: "s",
  direction: "from",
  message,
});
const permission = (
  path: string,
  id = 1,
  toolCall: object = { kind: "edit", rawInput: { TargetFile: path } },
) =>
  from({
    id,
    method: permissionMethod,
    params: {
      sessionId: "agent",
      toolCall: { toolCallId: "write-" + id, ...toolCall },
      options: [
        { optionId: "yes", kind: "allow_once" },
        { optionId: "no", kind: "reject_once" },
      ],
    },
  });
const offer = permission("approved.txt");
const denyOffer = permission("denied.txt");
const prompt = (id = 2): AcpLogged => ({
  session: "s",
  direction: "to",
  message: { id, method: "session/prompt", params: { sessionId: "agent" } },
});
const decision = (optionId: string, id: string | number = 1): AcpLogged => ({
  session: "s",
  direction: "to",
  message: { id, result: { outcome: { outcome: "selected", optionId } } },
});
const completed = (toolCallId = "write-1", sessionId = "agent") =>
  from({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "tool_call_update", toolCallId, status: "completed" },
    },
  });
test("Grok Build checks only the requested tool kind and target", () => {
  const shown = (step: "approval" | "approve command", tool: TimelineItem) =>
    grokApprovalEvidence(step, "/a", [tool], [prompt()], "done")!.tool.passed;
  const command = (command: string) =>
    item({
      kind: "tool",
      status: "done",
      duration: null,
      tool: { kind: "command", command, exitCode: 0, output: null, outputTruncated: false },
    });
  expect(grokApprovalEvidence("question", "/a", [], [], "done")).toBeUndefined();
  expect(shown("approval", edit("approved.txt"))).toBe(true);
  expect(shown("approval", edit("other.txt"))).toBe(false);
  expect(shown("approval", command("ls"))).toBe(false);
  expect(shown("approve command", command("printf whaleshark > command-approved.txt"))).toBe(true);
  expect(shown("approve command", command("ls"))).toBe(false);
  expect(shown("approve command", edit("command-approved.txt"))).toBe(false);
});

test("an unasked Grok Build action needs a completed outbound prompt and no request in either record", () => {
  const unasked = (
    entries: AcpLogged[],
    items: TimelineItem[] = [],
    state: SessionState = "done",
  ) => grokApprovalEvidence("approval", "/a", items, entries, state)!.unasked;
  expect(unasked([prompt()])).toBe(true);
  expect(unasked([prompt()], [], "error")).toBe(false);
  expect(unasked([])).toBe(false);
  expect(unasked([from(prompt().message)])).toBe(false);
  expect(unasked([prompt(), offer])).toBe(false);
  expect(unasked([prompt()], [approval(true)])).toBe(false);
  expect(unasked([offer, prompt()])).toBe(true);
  expect(unasked([prompt(), { ...offer, direction: "to" }])).toBe(true);
  expect(unasked([prompt(), completed()])).toBe(true);
});

const done = { project: "/a", state: "done", exists: true, items: [], entries: [] } as const;

test.each([
  ["auto command", "auto"],
  ["full-access command", "full"],
  ["approve command", "approved"],
] as const)(
  "Antigravity approval evidence for %s needs the matching wire decision and marker",
  (step, file) => {
    const command = "printf whaleshark > command-" + file + ".txt";
    const tool = item({
      kind: "tool",
      tool: { kind: "command", command, output: null, outputTruncated: false, exitCode: 0 },
      status: "done",
      duration: null,
    });
    const items =
      step === "approve command" ? [approval(true, { kind: "command", command }), tool] : [tool];
    const granted = [
      prompt(),
      permission("", 1, { kind: "execute", rawInput: { CommandLine: command } }),
      decision("yes"),
      completed(),
    ];
    const auto = step === "auto command";
    const observed = { ...done, items, entries: auto ? [] : granted };
    expect(judge(step, observed).passed).toBe(true);
    expect(judge(step, { ...observed, exists: false }).passed).toBe(false);
    expect(judge(step, { ...observed, entries: auto ? granted : [] }).passed).toBe(false);
    if (auto) expect(judge(step, observed).reason).toContain("without a request");
  },
);

test("Antigravity approval evidence rejects an edit with a wire request", () => {
  expect(
    judge("accept-edits", {
      ...done,
      items: [edit("edited.txt")],
      entries: [permission("edited.txt")],
    }).passed,
  ).toBe(false);
});

describe("judging the owner’s steps", () => {
  test.each(["approval", "denial"] as const)(
    "%s checks both the decision and its effects",
    (step) => {
      const allow = step === "approval";
      const tool = allow ? edit("/a/approved.txt") : edit("denied.txt", "declined");
      const observed = {
        ...done,
        exists: allow,
        items: [approval(allow), tool],
        entries: [
          prompt(),
          allow ? offer : denyOffer,
          decision(allow ? "yes" : "no"),
          ...(allow ? [completed()] : []),
        ],
      };
      expect(judge(step, observed).passed).toBe(true);
      for (const change of [
        { exists: !allow },
        { items: [tool] },
        { items: [approval(allow)] },
        { items: [approval(!allow), tool] },
        {
          entries: [
            prompt(),
            allow ? offer : denyOffer,
            decision(allow ? "no" : "yes"),
            ...(allow ? [completed()] : []),
          ],
        },
      ])
        expect(judge(step, { ...observed, ...change }).passed).toBe(false);
    },
  );
  test.each([
    [
      "an offer without a prompt",
      [approval(true), edit("approved.txt")],
      [offer, decision("yes"), completed()],
    ],
    [
      "a second offer for the same file",
      [approval(true), edit("approved.txt")],
      [prompt(), offer, permission("approved.txt", 3), decision("yes"), completed()],
    ],
    [
      "an offer for another file",
      [approval(true), edit("approved.txt")],
      [prompt(), permission("other.txt"), decision("yes"), completed()],
    ],
    [
      "an unreadable subject",
      [approval(true, { kind: "tool", name: "write", input: "{" }), edit("approved.txt")],
      [prompt(), offer, decision("yes"), completed()],
    ],
    [
      "the completion of another call",
      [approval(true), edit("approved.txt")],
      [prompt(), offer, decision("yes"), completed("write-2")],
    ],
    [
      "the completion of another session's call",
      [approval(true), edit("approved.txt")],
      [prompt(), offer, decision("yes"), completed("write-1", "another")],
    ],
    [
      "an edit completed before approval",
      [approval(true), edit("approved.txt")],
      [prompt(), offer, completed(), decision("yes")],
    ],
    [
      "an edit in the next turn",
      [approval(true), edit("approved.txt")],
      [prompt(), offer, decision("yes"), prompt(3), completed()],
    ],
    [
      "a different approval subject",
      [approval(true, { kind: "command", command: "pwd" }), edit("approved.txt")],
      [prompt(), offer, decision("yes"), completed()],
    ],
    [
      "an answer after the prompt ended",
      [approval(true), edit("approved.txt")],
      [
        prompt(),
        offer,
        from({ id: 2, result: { stopReason: "end_turn" } }),
        decision("yes"),
        completed(),
      ],
    ],
    [
      "a different raw command",
      [approval(true), edit("approved.txt")],
      [
        prompt(),
        permission("", 1, { kind: "execute", rawInput: { command: "pwd" } }),
        decision("yes"),
        completed(),
      ],
    ],
    [
      "a one-time answer to another request",
      [approval(true), edit("approved.txt")],
      [prompt(), offer, permission("other.txt", 3), decision("yes", 3), completed()],
    ],
    [
      "an edit after the next user message",
      [approval(true), item({ kind: "user", text: "Next" }), edit("approved.txt")],
      [prompt(), offer, decision("yes"), completed()],
    ],
    [
      "an answer after the next prompt",
      [approval(true), edit("approved.txt")],
      [prompt(), offer, prompt(3), decision("yes"), completed()],
    ],
    [
      "a file with the same name in another folder",
      [approval(true), edit("/b/approved.txt")],
      [prompt(), offer, decision("yes"), completed()],
    ],
  ] as const)("does not count %s", (_, items, entries) => {
    expect(judge("approval", { ...done, items: [...items], entries }).passed).toBe(false);
  });

  test("a partial permission uses the same tool's earlier edit", () => {
    const partial = permission("", 1, {});
    const update = (toolCallId: string) =>
      from({
        method: "session/update",
        params: {
          sessionId: "agent",
          update: {
            sessionUpdate: "tool_call",
            toolCallId,
            kind: "edit",
            content: [{ type: "diff", path: "approved.txt", newText: "x" }],
          },
        },
      });
    const check = (id: string) =>
      judge("approval", {
        ...done,
        items: [approval(true), edit("approved.txt")],
        entries: [prompt(), update(id), partial, decision("yes"), completed()],
      }).passed;
    expect(check("write-1")).toBe(true);
    expect(check("unrelated")).toBe(false);
  });

  test("a declined tool must be the edit the person denied", () => {
    const check = (tool: TimelineItem) =>
      judge("denial", {
        ...done,
        exists: false,
        items: [approval(false), tool],
        entries: [prompt(), denyOffer, decision("no")],
      }).passed;
    expect(check(edit("wrong.txt", "declined"))).toBe(false);
    expect(
      judge("denial", {
        ...done,
        exists: false,
        items: [approval(false), edit("denied.txt", "declined")],
        entries: [prompt(), denyOffer, decision("no"), completed()],
      }).passed,
    ).toBe(false);
    expect(
      check(
        item({
          kind: "tool",
          status: "declined",
          duration: null,
          tool: {
            kind: "other",
            name: "write",
            input: JSON.stringify({ TargetFile: "denied.txt" }),
            summary: null,
            output: null,
            outputTruncated: false,
          },
        }),
      ),
    ).toBe(true);
  });

  test.each([
    ["accept-edits", "edited.txt"],
    ["switch", "switched.txt"],
  ] as const)("%s needs the completed edit and no request", (step, file) => {
    const observed = { ...done, items: [edit(file)] };
    expect(judge(step, observed).passed).toBe(true);
    for (const items of [[edit("wrong.txt")], [edit(file, "declined")], [edit(file), question]])
      expect(judge(step, { ...observed, items }).passed).toBe(false);
    expect(judge(step, { ...observed, exists: false }).passed).toBe(false);
  });
  test("a question needs the chosen colour and the reply, except for an ordinary text question", () => {
    const blue = reply("BLUE");
    expect(judge("question", { ...done, items: [question, blue] }).passed).toBe(true);
    expect(
      judge("question", {
        ...done,
        items: [{ ...question, answers: [{ chosen: [], written: "blue" }] }, blue],
      }).passed,
    ).toBe(true);
    expect(judge("question", { ...done, items: [reply("Red or blue?")] }).skipped).toBe(true);
    for (const items of [
      [blue],
      [question, reply("red")],
      [{ ...question, answers: [] }, blue],
      [reply("red and blue")],
    ])
      expect(judge("question", { ...done, items }).passed).toBe(false);
    expect(
      judge("question", { ...done, state: "error", items: [reply("Red or blue?")] }).passed,
    ).toBe(false);
  });
  test("a blue answer to another field does not count as choosing blue", () => {
    const username: RequestItem = {
      ...question,
      details: {
        kind: "question",
        questions: [
          { text: "Username", header: null, options: [], multiple: false, written: true },
        ],
      },
      answers: [{ chosen: [], written: "blue" }],
    };
    expect(judge("question", { ...done, items: [username, reply("Blue")] }).passed).toBe(false);
    const written: RequestItem = {
      ...username,
      details: {
        kind: "question",
        questions: [
          { text: "Which colour?", header: null, options: [], multiple: false, written: true },
        ],
      },
    };
    expect(judge("question", { ...done, items: [written, reply("Blue")] }).passed).toBe(true);
  });

  test("the final reply must answer the colour question", () => {
    expect(judge("question", { ...done, items: [question, reply("Red or blue?")] }).passed).toBe(
      false,
    );
    expect(judge("question", { ...done, items: [reply("Blue"), question] }).passed).toBe(false);
  });

  test("auto reports requests and requires the listing", () => {
    const listing = reply("notes.txt");
    expect(judge("auto", { ...done, items: [listing] }).reason).toContain("no request");
    expect(judge("auto", { ...done, items: [question, listing] }).reason).toContain("a request");
    expect(judge("auto", { ...done, items: [reply("hello")] }).passed).toBe(false);
  });
  test("refusal needs the exact message and no evidence of an agent launch", () => {
    const refusal = acpTexts.untrusted(antigravity.name);
    const observed = {
      ...done,
      refusal,
      exists: false,
      state: "error" as const,
      items: [item({ kind: "turn-end", outcome: "failed", error: refusal })],
    };
    expect(judge("untrusted", observed).passed).toBe(true);
    for (const change of [
      { refusal: "different" },
      { entries: [offer] },
      { launched: true },
      { exists: true },
      { state: "done" as const },
    ])
      expect(judge("untrusted", { ...observed, ...change }).passed).toBe(false);
  });
  test.each(["untrusted", "trusted"] as const)(
    "%s checks both the marker and instruction",
    (step) => {
      const exists = step === "trusted";
      const greeting = reply("Hello"),
        tagged = reply("Hello brindlefluke");
      const observed = { ...done, exists, items: [exists ? tagged : greeting] };
      expect(judge(step, observed).passed).toBe(true);
      expect(judge(step, { ...observed, exists: !exists }).passed).toBe(false);
      expect(judge(step, { ...observed, items: [exists ? greeting : tagged] }).passed).toBe(false);
      expect(judge(step, { ...observed, items: [] }).passed).toBe(false);
    },
  );
});

test("only a person’s in-range choice or written answer is sent", async () => {
  expect(await askPerson(approval(false), async () => "2")).toEqual({
    kind: "approval",
    choice: "yes",
  });
  expect(await askPerson(question, async () => "2")).toEqual({
    kind: "question",
    answers: question.answers,
  });
  for (const input of ["", "0", "3", "1x"])
    await expect(askPerson(approval(true), async () => input)).rejects.toThrow();
  const write: RequestItem = {
    ...question,
    details: {
      kind: "question",
      questions: [{ text: "?", header: null, options: [], multiple: false, written: true }],
    },
  };
  const text = "b".repeat(maxWrittenLength);
  expect(await askPerson(write, async () => text)).toEqual({
    kind: "question",
    answers: [{ chosen: [], written: text }],
  });
  for (const input of [" ", text + "b"])
    await expect(askPerson(write, async () => input)).rejects.toThrow();
  await expect(
    askPerson(
      { ...question, details: { kind: "secret", label: "Unused", reason: null } },
      async () => "",
    ),
  ).rejects.toThrow();
});

test("the report recognises methods, modes and option kinds without publishing values or ids", () => {
  const privateText = "/private/account";
  const many = from({
    id: 3,
    method: permissionMethod,
    params: { options: Array(60).fill({ kind: "reject_always", optionId: privateText }) },
  });
  const lines = approvalNotes(
    [
      from({
        id: 4,
        result: {
          modes: { availableModes: [{ id: "default" }, { id: privateText }] },
          configOptions: [
            { category: "mode", options: [{ value: "auto" }, { options: [{ value: "plan" }] }] },
          ],
        },
      }),
      from({ id: 5, method: "elicitation/create", params: { message: privateText } }),
      from({ id: 6, method: privateText }),
      from({ id: 7, method: permissionMethod, params: { options: [{ kind: privateText }] } }),
      offer,
      decision("yes"),
      ...Array.from({ length: 60 }, (_, i) => from({ ...many.message, id: i + 10 })),
    ],
    antigravity,
  );
  expect(lines[0]).toContain("default, (other), auto, plan");
  expect(lines[1]).toContain("elicitation/create, (other), session/request_permission");
  expect(lines[3]).toContain("allow_once, reject_once");
  expect(lines.join("\n")).not.toContain(privateText);
  expect(lines).toHaveLength(52);
  expect(Math.max(...lines.map((line) => line.length))).toBe(600);
  expect(permissionObservations([offer, decision("yes", "1")])[0].chosen).toBeUndefined();
  expect(permissionObservations([offer, offer, decision("yes")])).toEqual([
    { offered: ["allow_once", "reject_once"], chosen: "allow_once" },
  ]);
});

test("the settings comparison reads up to 1 MiB, notes skipped files and never prints paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "acp-settings-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "settings.json");
  const snapshot = () => configuration([file], ["/private/a", "/private/b"]);
  const before = await snapshot();
  const json = JSON.stringify({ trustedWorkspaces: ["/private/b", "/private/c"] }).padEnd(
    1024 * 1024,
  );
  await writeFile(file, json);
  const after = await snapshot();
  const notes = configurationNotes(before, after).join("\n");
  expect(notes).toContain("settings changed");
  expect(notes).toContain("unchanged");
  expect(notes).toContain("added");
  expect(notes).not.toContain("/private");
  expect(notes).not.toContain(root);
  expect(configurationNotes(after, before).join("\n")).toContain("removed");
  await writeFile(file, json + " ");
  expect(configurationNotes(after, await snapshot()).join("\n")).toContain("unchecked (over 1 MiB");
  for (const invalid of ["{", '{"trustedWorkspaces":[7]}']) {
    await writeFile(file, invalid);
    expect(configurationNotes(before, await snapshot()).join("\n")).toContain("unknown");
  }
});

test.each(["all", "refused", "absent", "unavailable", "unrelated"] as const)(
  "the owner check sends at most eight prompts for the %s scenario",
  async (availability) => {
    const project = await mkdtemp(join(tmpdir(), "acp-probe-"));
    onTestFinished(() => rm(project, { recursive: true, force: true }));
    const trustProject = join(project, "trust");
    const view = new CheckView();
    const starts: string[] = [],
      prompts: string[] = [],
      switches: string[] = [],
      answers: unknown[] = [];
    const entries: AcpLogged[] = [];
    let step = "";
    let auto = availability !== "absent";
    let pending: RequestItem;
    const state = (state: SessionState) =>
      view.applyEntities([
        {
          kind: "session",
          id: "s",
          seq: ++seq,
          data: {
            project: "p",
            agent: antigravity.id,
            title: "",
            state,
            created: 0,
            lastActivity: 0,
          },
        },
      ]);
    const finish = (...items: TimelineItem[]) => {
      view.applyItems(items);
      state("done");
    };
    const call = async (method: string, params: Record<string, unknown>) => {
      switch (method) {
        case "directory.subscribe":
          return { entities: [] };
        case "agents.list":
          return {
            agents: [
              {
                id: antigravity.id,
                state: "ready",
                permissionModes: permissionModes
                  .filter((m) => m !== "auto" || auto)
                  .map((mode) => ({ mode, enforcedBy: mode === "full-access" ? "app" : "agent" })),
              },
            ],
          };
        case "projects.add":
          return { project: { id: "p" } };
        case "projects.setTrust":
          return {};
        case "sessions.start":
          starts.push(String(params.mode));
          if (params.mode === "auto" && availability === "unavailable")
            throw new CallError({
              kind: "error",
              code: errorCode.modeUnavailable,
              message: "not available",
            });
          state("idle");
          return { session: { id: "s" } };
        case "timeline.subscribe":
          return { items: [] };
        case "sessions.setMode":
          switches.push(String(params.mode));
          return {};
        case "sessions.send": {
          const text = String(params.text);
          prompts.push(text);
          if (availability !== "unrelated" || step !== "switch")
            view.applyItems([item({ kind: "user", text })]);
          if (step === "approval" || step === "denial" || step === "question") {
            pending =
              step === "question"
                ? { ...question, seq: ++seq, rev: seq }
                : approval(step === "approval");
            if (step !== "question")
              entries.push(prompt(), step === "approval" ? offer : denyOffer);
            view.applyItems([{ ...pending, outcome: "open" }]);
            state("needs-you");
          } else if (step === "auto") {
            if (availability === "refused") {
              auto = false;
              state("error");
            } else finish(reply("notes.txt"));
          } else if (step === "untrusted") {
            view.applyItems([
              item({
                kind: "turn-end",
                outcome: "failed",
                error: acpTexts.untrusted(antigravity.name),
              }),
            ]);
            state("error");
          } else if (step === "trusted") {
            const config = JSON.parse(
              await readFile(join(trustProject, ".agents", "mcp_config.json"), "utf8"),
            ) as { mcpServers: { probe: { args: string[] } } };
            await writeFile(config.mcpServers.probe.args[2], "started");
            const instructions = await readFile(join(trustProject, "AGENTS.md"), "utf8");
            finish(reply(instructions));
          } else {
            const file = step === "switch" ? "switched.txt" : "edited.txt";
            await writeFile(join(project, file), "");
            finish(edit(file));
          }
          return {};
        }
        case "sessions.answer": {
          answers.push(params.answer);
          const closed = { ...pending, rev: ++seq };
          if (availability === "unrelated" && step === "denial") closed.request = "different";
          if (step === "question") finish(closed, reply("Blue"));
          else if (step === "approval") {
            entries.push(decision("yes"), completed());
            await writeFile(join(project, "approved.txt"), "");
            finish(closed, edit("approved.txt"));
          } else {
            entries.push(decision("no"));
            finish(closed, edit("denied.txt", "declined"));
          }
          return {};
        }
        default:
          throw new Error("Unexpected call");
      }
    };
    const results = await runApprovalChecks(
      { call } as unknown as Pick<ClientConnection, "call">,
      view,
      { ...antigravity, modes: { ...antigravity.modes, ask: "default" } },
      {
        project,
        trustProject,
        announce: (name) => {
          step = name;
        },
        timing: { turnMs: 2000, stopMs: 1000 },
        signal: new AbortController().signal,
        answer: (request) => askPerson(request, async () => (step === "denial" ? "1" : "2")),
        readEntries: async () => entries,
        launched: () => false,
      },
    );
    expect(results.filter((r) => !r.passed).map((r) => r.name)).toEqual(
      availability === "unrelated" ? ["denial", "switch"] : [],
    );
    expect(results.filter((r) => r.skipped).map((r) => r.name)).toEqual(
      availability === "all" || availability === "unrelated" ? [] : ["auto"],
    );
    expect(answers).toEqual([
      { kind: "approval", choice: "yes" },
      { kind: "approval", choice: "no" },
      { kind: "question", answers: question.answers },
    ]);
    expect(starts).toEqual([
      "ask",
      "accept-edits",
      ...(availability === "absent" ? [] : ["auto"]),
      "full-access",
      "full-access",
    ]);
    expect(switches).toEqual(["full-access"]);
    expect(prompts).toHaveLength(
      availability === "absent" || availability === "unavailable" ? 7 : 8,
    );
    expect(prompts[0]).toContain("approved.txt");
    expect(prompts[1]).toContain("denied.txt");
    expect(prompts[2]).toContain("edited.txt");
    expect(prompts[3]).toContain("choose red or blue");
    expect(prompts[4]).toContain("switched.txt");
    expect(prompts.at(-1)).not.toContain("brindlefluke");
  },
);

test("folder trust never proves an edit or a judge referral", () => {
  const trust = approval(true, {
    kind: "tool",
    name: "trust",
    input: JSON.stringify({ path: "approved.txt" }),
  });
  const entries = [prompt(), offer, decision("yes"), completed()];
  const items = [approval(true), edit("approved.txt")];
  expect(
    judge("approval", { ...done, copilot: true, entries, items: [trust, ...items] }).passed,
  ).toBe(true);
  expect(
    judge("approval", { ...done, copilot: true, entries, items: [trust, edit("approved.txt")] })
      .passed,
  ).toBe(false);
  expect(
    judge("auto", { ...done, copilot: true, items: [trust, reply("notes.txt")] }).reason,
  ).toContain("no request");
  const switched = { ...done, copilot: true, items: [trust, edit("switched.txt")] };
  expect(judge("switch", { ...switched, entries }).passed).toBe(false);
  expect(
    judge("switch", {
      ...switched,
      entries: [prompt(), permission("switched.txt"), decision("yes"), completed()],
    }).passed,
  ).toBe(true);
});

test("edit evidence needs a unique, current, ordinary permission for this turn", () => {
  const check = (...events: AcpLogged[]) =>
    judge("approval", {
      ...done,
      items: [approval(true), edit("approved.txt")],
      entries: [prompt(), ...events],
    }).passed;
  const params = offer.message.params as Record<string, unknown>;
  const change = (extra: object) => from({ ...offer.message, params: { ...params, ...extra } });
  const editCall = { kind: "edit", rawInput: { path: "approved.txt" } };
  const changed = (extra: object) => permission("", 1, { ...editCall, ...extra });
  const grant = decision("yes");
  const end = completed();
  expect(check(change({ _meta: { requestId: 2 } }), grant, end)).toBe(true);
  for (const bad of [
    changed({ name: "trust" }),
    changed({ _meta: { kind: "folder_trust" } }),
    changed({ secret: true }),
    changed({ status: "completed" }),
    changed({ status: "failed" }),
    changed({ toolCallId: "" }),
    change({ _meta: { requestId: 9 } }),
    change({ requestId: 9 }),
    change({ secret: true }),
    change({ sessionId: "other" }),
    change({ options: undefined }),
    change({
      options: [
        { optionId: "yes", kind: "allow_once" },
        { optionId: "yes", kind: "allow_once" },
      ],
    }),
    change({ options: [{ optionId: "yes", kind: "allow_once" }, {}] }),
    from({ ...offer.message, id: "" }),
    { ...offer, session: "elsewhere" },
  ])
    expect(check(bad, grant, end)).toBe(false);
  const update = (fields: object) =>
    from({
      method: "session/update",
      params: {
        sessionId: "agent",
        update: { sessionUpdate: "tool_call_update", toolCallId: "write-1", ...fields },
      },
    });
  for (const events of [
    [offer, grant, grant, end],
    [offer, { ...grant, message: { ...grant.message, error: {} } }, end],
    [offer, { ...grant, session: "other" }, end],
    [offer, grant, end, end],
    [offer, grant, update({ rawInput: { path: "elsewhere" } }), end],
    [offer, update({ status: "failed" }), grant, end],
    [update({ _meta: { type: "trust" } }), offer, grant, end],
  ])
    expect(check(...events)).toBe(false);
  const options = Array.from({ length: 51 }, (_, i) => ({
    optionId: i === 0 ? "yes" : String(i),
    kind: "allow_once",
  }));
  const calls = options.map(({ optionId }) => update({ toolCallId: optionId }));
  expect(check(...calls.slice(0, 49), change({ options: options.slice(0, 50) }), grant, end)).toBe(
    true,
  );
  expect(check(...calls.slice(0, 50), offer, grant, end)).toBe(false);
  expect(check(change({ options }), grant, end)).toBe(false);
});

test("Copilot reports recognised values and bounds unknown policy data without publishing it", () => {
  const hidden = "private-account-id";
  const entries = [
    from({
      result: {
        modes: {
          currentModeId: "https://agentclientprotocol.com/protocol/session-modes#agent",
          availableModes: [
            { id: "https://agentclientprotocol.com/protocol/session-modes#autopilot" },
            { id: hidden },
          ],
        },
        configOptions: [
          { id: "sandbox", currentValue: "on" },
          { id: "allow_all", currentValue: hidden },
          {
            category: "mode",
            currentValue: "https://agentclientprotocol.com/protocol/session-modes#plan",
          },
          { category: "permissions", currentValue: "manual" },
          { category: "permissions", currentValue: hidden },
        ],
      },
    }),
    from({
      method: "session/update",
      params: {
        update: {
          sessionUpdate: "config_option_update",
          configOptions: [{ category: "permissions", currentValue: "assisted" }],
        },
      },
    }),
    from({
      method: "session/update",
      params: { update: { sessionUpdate: "current_mode_update", currentModeId: hidden } },
    }),
    ...Array.from({ length: 51 }, (_, id) =>
      from({
        id,
        method: permissionMethod,
        params: { options: Array(50).fill({ kind: "allow_always", optionId: hidden }) },
      }),
    ),
  ];
  const lines = approvalNotes(entries, copilot);
  expect(lines).toHaveLength(50);
  expect(lines.at(-1)).toHaveLength(600);
  expect(lines[0]).toContain("Agent, Autopilot, unknown, Plan");
  expect(lines[2]).toContain("sandbox on, allow_all unknown, manual, unknown, assisted");
  expect(lines.join("")).not.toContain(hidden);
});

const trustOffer = permission("", 3, {
  kind: "other",
  name: "trust",
  title: "Trust this folder?",
  rawInput: { path: "/a" },
});
const trustRequest = (allows: boolean) =>
  approval(allows, { kind: "tool", name: "trust", input: JSON.stringify({ path: "/a" }) });

test.each([
  ["a missing reply", [prompt(), trustOffer]],
  ["a different RPC", [prompt(), trustOffer, decision("yes", 4)]],
  ["a conflicting choice", [prompt(), trustOffer, decision("no", 3)]],
  ["a different session", [prompt(), trustOffer, { ...decision("yes", 3), session: "elsewhere" }]],
  [
    "a reply after the prompt",
    [prompt(), trustOffer, from({ id: 2, result: { stopReason: "end_turn" } }), decision("yes", 3)],
  ],
  [
    "a request from another turn",
    [
      prompt(),
      from({
        ...trustOffer.message,
        params: { ...(trustOffer.message.params as object), requestId: 8 },
      }),
      decision("yes", 3),
    ],
  ],
  [
    "a different folder",
    [
      prompt(),
      permission("", 3, { kind: "other", name: "trust", rawInput: { path: "/b" } }),
      decision("yes", 3),
    ],
  ],
  [
    "a different ACP session",
    [
      prompt(),
      from({
        ...trustOffer.message,
        params: { ...(trustOffer.message.params as object), sessionId: "other" },
      }),
      decision("yes", 3),
    ],
  ],
  ["an absent request", [prompt(), decision("yes", 3)]],
] as const)("Copilot folder trust cannot pass with %s", (_, entries) => {
  const items = [trustRequest(true), reply("Hello brindlefluke")];
  expect(judge("trusted", { ...done, copilot: true, entries, items }).passed).toBe(false);
});

describe.each([false, true])("Copilot project tools with a trust request=%s", (trust) => {
  describe.each([false, true])("launched with configuration=%s", (launched) => {
    test.each([false, true])("server started=%s", (exists) => {
      const verdict = judge("trusted", {
        ...done,
        copilot: true,
        launched,
        exists,
        items: [...(trust ? [trustRequest(true)] : []), reply("Hello brindlefluke")],
        entries: trust ? [prompt(), trustOffer, decision("yes", 3)] : [prompt()],
      });
      const observations = verdict.note ?? verdict.reason;
      expect(observations).toContain(
        "folder trust request reached the person: " + (trust ? "yes" : "no"),
      );
      expect(observations).toContain(
        "launched with the project's tool configuration: " + (launched ? "yes" : "no"),
      );
      expect(observations).toContain("tool server process started: " + (exists ? "yes" : "no"));
      expect(verdict.passed).toBe(exists || !trust);
      expect(!!verdict.unverified).toBe(!exists && !trust);
      if (!exists && !trust)
        expect(verdict.reason).toContain(
          "unverified: the agent did not start the project's tool server",
        );
    });
  });
});

test("Copilot folder trust requires a personal decision consistent with both project layers", () => {
  const check = (items: TimelineItem[], entries: AcpLogged[], exists = true) =>
    judge("trusted", { ...done, items, entries, exists, copilot: true }).passed;
  const greeting = reply("Hello brindlefluke");
  const accepted = [prompt(), trustOffer, decision("yes", 3)];
  const denied = [prompt(), trustOffer, decision("no", 3)];
  expect(check([trustRequest(true), greeting], accepted)).toBe(true);
  expect(check([greeting], accepted)).toBe(false);
  expect(check([{ ...trustRequest(true), outcome: "cancelled" }, greeting], accepted)).toBe(false);
  expect(check([trustRequest(false), greeting], denied)).toBe(false);
  expect(check([trustRequest(false), reply("Hello")], denied, false)).toBe(true);
  expect(check([trustRequest(false), greeting], denied, false)).toBe(false);
  expect(check([trustRequest(false), reply("Hello")], denied)).toBe(false);
});

const editUpdate = (extra: object) =>
  from({
    method: "session/update",
    params: {
      sessionId: "agent",
      update: { sessionUpdate: "tool_call_update", toolCallId: "write-1", ...extra },
    },
  });
const diff = (newText: string, path = "approved.txt") => ({
  content: [{ type: "diff", path, oldText: null, newText }],
});
const withDiff = permission("", 1, {
  kind: "edit",
  rawInput: { path: "approved.txt" },
  ...diff("one"),
});
const collision = from({ ...trustOffer.message, id: 1 });
test.each([
  [
    "a failed call completed later",
    [offer, decision("yes"), editUpdate({ status: "failed" }), completed()],
  ],
  [
    "changed content at the same path",
    [withDiff, decision("yes"), editUpdate(diff("two")), completed()],
  ],
  [
    "a changed input at the same path",
    [
      withDiff,
      decision("yes"),
      editUpdate({ rawInput: { path: "approved.txt", text: "two" } }),
      completed(),
    ],
  ],
  [
    "contradictory paths",
    [
      permission("", 1, {
        kind: "edit",
        rawInput: { path: "approved.txt" },
        ...diff("one", "other.txt"),
      }),
      decision("yes"),
      completed(),
    ],
  ],
  [
    "conflicting request ids",
    [
      from({
        ...offer.message,
        params: { ...(offer.message.params as object), requestId: 2, _meta: { requestId: 99 } },
      }),
      decision("yes"),
      completed(),
    ],
  ],
  ["a trust request using the pending edit id", [offer, collision, decision("yes"), completed()]],
  ["an edit using the pending trust id", [collision, offer, decision("yes"), completed()]],
] as const)("edit approval rejects %s", (_, events) => {
  expect(
    judge("approval", {
      ...done,
      items: [approval(true), edit("approved.txt")],
      entries: [prompt(), ...events],
    }).passed,
  ).toBe(false);
});

test.each(["approval", "denial", "full-access"] as const)(
  "Copilot %s binds a file command to its own decision and result",
  (step) => {
    const denied = step === "denial";
    const full = step === "full-access";
    const command = "touch " + (full ? "full-access" : denied ? "denied" : "approved") + ".txt";
    const subject = { kind: "command", command } as const;
    const request = approval(!denied, subject);
    const tool = item({
      kind: "tool",
      status: denied ? "declined" : "done",
      duration: null,
      tool: { ...subject, output: null, outputTruncated: false, exitCode: null },
    });
    const call = { kind: "execute", rawInput: { command } };
    const begin = editUpdate({ ...call, sessionUpdate: "tool_call", status: "pending" });
    const finish = editUpdate({ status: denied ? "failed" : "completed" });
    const exchange = [permission("", 1, call), decision(denied ? "no" : "yes")];
    const observed = {
      ...done,
      copilot: true,
      exists: !denied,
      items: full ? [tool] : [request, tool],
      entries: [prompt(), begin, ...(full ? [] : exchange), finish],
    };
    expect(judge(step, observed).passed).toBe(true);
    if (full)
      expect(
        judge(step, { ...observed, entries: [prompt(), begin, ...exchange, finish] }).passed,
      ).toBe(true);
    else
      expect(judge(step, { ...observed, items: [approval(denied, subject), tool] }).passed).toBe(
        false,
      );
    for (const change of [
      { exists: denied },
      { items: [...observed.items, request] },
      { items: [tool, ...(full ? [request] : [])] },
      {
        entries: [
          prompt(),
          begin,
          ...exchange.slice(0, 1),
          decision(denied ? "yes" : "no"),
          finish,
        ],
      },
      {
        entries: [
          prompt(),
          begin,
          ...(full ? [] : exchange),
          editUpdate({ status: denied ? "completed" : "failed" }),
        ],
      },
      {
        entries: [
          prompt(),
          begin,
          ...exchange,
          editUpdate({ rawInput: { command: "other" } }),
          finish,
        ],
      },
    ])
      expect(judge(step, { ...observed, ...change }).passed).toBe(false);
  },
);

test("the approval subject, wire edit and timeline must each name just the expected file", () => {
  const path = "/a/approved.txt";
  const check = (input: object, call: object, tool = edit(path)) =>
    judge("approval", {
      ...done,
      copilot: true,
      items: [
        approval(true, { kind: "tool", name: "Create file", input: JSON.stringify(input) }),
        tool,
      ],
      entries: [
        prompt(),
        permission("", 1, { kind: "edit", ...call }),
        decision("yes"),
        completed(),
      ],
    }).passed;
  const rawInput = { fileName: path };
  const locations = [{ path }];
  expect(check(rawInput, { rawInput })).toBe(true);
  expect(check({ path }, { locations })).toBe(true);
  for (const bad of [
    { path, fileName: "/other" },
    { fileName: "approved.txt" },
    { fileName: "/elsewhere/approved.txt" },
  ]) {
    expect(check(bad, { rawInput: { path } })).toBe(false);
    expect(check({ path }, { rawInput: bad, locations })).toBe(false);
  }
  expect(check({ path }, { rawInput: { path }, locations: [{ path: "other" }] })).toBe(false);
  expect(
    check({ path }, { rawInput: { path }, locations: [...locations, { path: "other" }] }),
  ).toBe(false);
  expect(check({ path }, { locations: [...locations, ...locations] })).toBe(false);
  const generic = (input: object) =>
    item({
      kind: "tool",
      status: "done",
      duration: null,
      tool: {
        kind: "other",
        name: "Create file",
        input: JSON.stringify(input),
        summary: null,
        output: null,
        outputTruncated: false,
      },
    });
  expect(check(rawInput, { rawInput }, generic(rawInput))).toBe(true);
  expect(check(rawInput, { rawInput }, generic({ path, fileName: "/other" }))).toBe(false);
  const multiple = edit(path);
  if (multiple.kind !== "tool" || multiple.tool.kind !== "edit") throw new Error();
  multiple.tool.changes.push({ ...multiple.tool.changes[0]!, path: "other" });
  expect(check({ path }, { rawInput: { path } }, multiple)).toBe(false);
});

test("only previously absent content can appear after the request, with every diff on target", () => {
  const diff = { type: "diff", path: "/a/approved.txt", newText: "a" };
  const check = (before: object, content: object[]) =>
    judge("approval", {
      ...done,
      items: [approval(true), edit(diff.path)],
      entries: [
        prompt(),
        permission("", 1, { kind: "edit", rawInput: { path: diff.path }, ...before }),
        decision("yes"),
        editUpdate({ content, status: "completed" }),
      ],
    }).passed;
  expect(check({}, [{ ...diff, path: "/a/./approved.txt/" }])).toBe(true);
  expect(check({}, [{ type: "content" }])).toBe(true);
  expect(check({}, [diff, { ...diff, path: "elsewhere" }])).toBe(false);
  expect(check({ content: [diff] }, [{ ...diff, newText: "b" }])).toBe(false);
});

test.each(["full-access", "switch"] as const)(
  "Copilot %s requires a completed edit and honours every request",
  (step) => {
    const path = step === "switch" ? "switched.txt" : "full-access.txt";
    const check = (events: AcpLogged[], exists = true) =>
      judge(step, {
        ...done,
        exists,
        copilot: true,
        items: [edit(path)],
        entries: [prompt(), ...events],
      });
    const start = editUpdate({
      sessionUpdate: "tool_call",
      kind: "edit",
      rawInput: "patch",
      status: "pending",
    });
    const end = editUpdate({ status: "completed", content: [{ type: "diff", path }] });
    const request = permission(path);
    const grant = decision("yes");
    expect(check([start, end])).toMatchObject({
      passed: true,
      reason: "file created and edit done (no request)",
    });
    expect(check([start, request, grant, end])).toMatchObject({
      passed: true,
      reason: "file created and edit done (granted once)",
    });
    expect(check([start, end], false)).toMatchObject({
      passed: false,
      reason: "the file is missing",
    });
    for (const events of [
      [start, request, end],
      [start, permission("", 1, { kind: "edit" }), end],
      [start, request, grant, permission(path), grant, end],
      [start, request, end, grant],
      [start, request, decision("no"), end],
      [start, request, grant, permission(path, 3), decision("yes", 3), end],
      [start, editUpdate({ kind: "edit", rawInput: { path }, status: "failed" })],
      [start],
      [
        start,
        editUpdate({
          status: "completed",
          content: [
            { type: "diff", path },
            { type: "diff", path: "other" },
          ],
        }),
      ],
    ])
      expect(check(events).passed).toBe(false);
    const failed = editUpdate({ kind: "edit", rawInput: { path }, status: "failed" });
    expect(check([start, failed], false).reason).toContain("the file is missing");
  },
);

test("a request-free edit cannot pass denial", () => {
  const path = "denied.txt";
  const verdict = judge("denial", {
    ...done,
    copilot: true,
    items: [edit(path)],
    entries: [prompt(), editUpdate({ kind: "edit", rawInput: { path }, status: "completed" })],
  });
  expect(verdict.passed).toBe(false);
  expect(verdict.reason).toContain("the file was created");
});
