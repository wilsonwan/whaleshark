import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { acpTexts } from "../apps/server/src/acp-texts.ts";
import { antigravity } from "../apps/server/src/antigravity.ts";
import {
  CallError,
  errorCode,
  maxWrittenLength,
  permissionModes,
  type ClientConnection,
  type ItemContent,
  type SessionState,
  type TimelineItem,
} from "../packages/protocol/src/index.ts";
import { approvalNotes, askPerson, judge, runApprovalChecks } from "./acp-approvals-check.ts";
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
const approval = (allows: boolean): RequestItem => ({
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
    subject: { kind: "tool", name: "write", input: null },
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
const from = (message: Record<string, unknown>): AcpLogged => ({
  session: "s",
  direction: "from",
  message,
});
const offer = from({
  id: 1,
  method: permissionMethod,
  params: {
    options: [
      { optionId: "yes", kind: "allow_once" },
      { optionId: "no", kind: "reject_once" },
    ],
  },
});
const decision = (optionId: string, id: string | number = 1): AcpLogged => ({
  session: "s",
  direction: "to",
  message: { id, result: { outcome: { outcome: "selected", optionId } } },
});
const done = { state: "done", exists: true, items: [], entries: [] } as const;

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
        entries: [offer, decision(allow ? "yes" : "no")],
      };
      expect(judge(step, observed).passed).toBe(true);
      for (const change of [
        { exists: !allow },
        { items: [tool] },
        { items: [approval(allow)] },
        { items: [approval(!allow), tool] },
        { entries: [offer, decision(allow ? "no" : "yes")] },
      ])
        expect(judge(step, { ...observed, ...change }).passed).toBe(false);
    },
  );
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

test.each(["all", "refused", "absent", "unavailable"] as const)(
  "the owner check sends at most eight prompts with auto %s",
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
          if (step === "approval" || step === "denial" || step === "question") {
            pending =
              step === "question"
                ? { ...question, seq: ++seq, rev: seq }
                : approval(step === "approval");
            if (step !== "question") entries.push(offer);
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
          if (step === "question") finish(closed, reply("Blue"));
          else if (step === "approval") {
            entries.push(decision("yes"));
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
      antigravity,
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
    expect(results.filter((r) => !r.passed)).toEqual([]);
    expect(results.filter((r) => r.skipped).map((r) => r.name)).toEqual(
      availability === "all" ? [] : ["auto"],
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
