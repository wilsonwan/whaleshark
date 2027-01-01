import { describe, expect, test } from "vite-plus/test";
import type { RequestItem } from "../timeline/model";
import {
  approvalRequest,
  messageRequest,
  toolsRequest,
  questionRequest,
  secretRequest,
  trustRequest,
} from "../test/requests";
import {
  agentWords,
  approvalChoices,
  closeRecord,
  endedWords,
  questionAsked,
  requestTitle,
  type ApprovalDetails,
  type RequestRecord,
  shownHunks,
  choiceLabel,
} from "./model";

const allow = { id: "yes", label: "Yes", allows: true } as const;
const deny = { id: "no", label: "No", allows: false } as const;

const details = <T extends { id: string }>({ id: _id, ...rest }: T) => rest;

describe("types", () => {
  test("an approval without a choice that allows, or without one that denies, does not compile", () => {
    // @ts-expect-error No choice allows.
    expect(() => approvalChoices([deny])).toThrow();
    // @ts-expect-error No choice denies.
    expect(() => approvalChoices([allow, allow])).toThrow();
    const unchecked: ApprovalDetails = {
      kind: "approval",
      title: "Run a command",
      subject: { kind: "command", command: "ls" },
      // @ts-expect-error A plain list of choices is not checked, even one that would pass.
      choices: [allow, deny],
    };
    expect(approvalChoices([deny, allow])).toEqual([deny, allow]);
    expect(unchecked.choices).toHaveLength(2);
  });

  test("a request item for a secret that holds a value does not compile", () => {
    const secret = details(secretRequest());
    // @ts-expect-error A secret's value is never kept.
    const item: RequestItem = {
      id: "r1",
      seq: 1,
      rev: 2,
      time: 0,
      kind: "request",
      request: "r1",
      details: secret,
      outcome: "answered",
      value: "hunter2",
    };
    const record: RequestRecord = { details: secret, outcome: "answered" };
    expect([item, record]).toHaveLength(2);
  });
});

describe("titles", () => {
  const edit = (...paths: string[]) => ({
    kind: "edit" as const,
    changes: paths.map((path) => ({
      change: "deleted" as const,
      path,
      binary: false as const,
      hunks: [],
    })),
  });
  const tool = { kind: "tool", name: "settings", input: null } as const;

  test("each kind is a question to the person", () => {
    const title = (fields: Parameters<typeof approvalRequest>[1]) =>
      requestTitle(approvalRequest("r", fields), "Codex");
    expect(title({ title: "Is this safe?" })).toBe("Run this command?");
    expect(title({ subject: edit("a.ts") })).toBe("Delete this file?");
    expect(title({ subject: { ...edit("a.ts"), changesOmitted: 2 } })).toBe("Edit these 3 files?");
    expect(title({ subject: tool })).toBe("Use this tool?");
    expect(title({ subject: tool, title: "Change the settings?" })).toBe("Change the settings?");
    const questions = questionRequest();
    expect(requestTitle(questions, "Codex")).toBe("Codex has 2 questions");
    expect(requestTitle({ ...questions, questions: [questions.questions[0]] }, "Codex")).toBe(
      "Codex has a question",
    );
    expect(requestTitle(secretRequest(), "Codex")).toBe("Give Codex a secret?");
    expect(requestTitle(trustRequest(), "Codex")).toBe("Trust this folder?");
  });

  test("a question is named by its own words, and several by how many there are", () => {
    const two = questionRequest();
    const [first] = two.questions;
    expect(questionAsked({ ...two, questions: [first] }, "Codex")).toBe(first.text);
    expect(questionAsked(two, "Codex")).toBe("Codex has 2 questions");
    expect(questionAsked(approvalRequest(), "Codex")).toBeNull();
  });

  test("the agent's own title is kept only when it adds something", () => {
    const words = (title: string, subject = approvalRequest().subject) =>
      agentWords(approvalRequest("r", { title, subject }));
    expect(words("Run a command")).toBeNull();
    expect(words("pnpm test")).toBeNull();
    expect(words("Send input to a terminal")).toBe("Send input to a terminal");
    expect(words("Is this safe?")).toBe("Is this safe?");
  });
});

test("a button does not say the same twice, unless two would read the same", () => {
  const labels = (...given: [label: string, allows: boolean][]) => {
    const choices = given.map(([label, allows], i) => ({ id: String(i), label, allows }));
    return choices.map((choice) => choiceLabel(choice, choices));
  };
  expect(labels(["Allow — Allow once", true], ["Deny — Deny", false])).toEqual([
    "Allow once",
    "Deny",
  ]);
  const more = "Allow — Yes, and accept all edits from now on";
  expect(labels([more, true], ["Deny", false])).toEqual([more, "Deny"]);
  const twice = ["Allow — Yes", "Allow — Once", "Allow — Yes, and tests"];
  expect(labels(...twice.map((label): [string, boolean] => [label, true]))).toEqual(twice);
  expect(labels(["Allow — Deny", true], ["Deny — Allow", false])).toEqual([
    "Allow — Deny",
    "Deny — Allow",
  ]);
});

describe("how a request ended", () => {
  const approval = details(approvalRequest());
  const questions = details(questionRequest());
  const chose = (label: string, allows: boolean) =>
    endedWords({ details: approval, outcome: "answered", choice: { label, allows } });

  test("says whether the person accepted the Android tools", () => {
    const tools = details(toolsRequest());
    const choice = { label: "Accept and install", allows: true };
    expect(endedWords({ details: tools, outcome: "answered", choice })).toBe(
      "You accepted the Android tools",
    );
    const later = { label: "Not now", allows: false };
    expect(endedWords({ details: tools, outcome: "answered", choice: later })).toBe(
      "You did not want the Android tools now",
    );
    expect(endedWords({ details: tools, outcome: "cancelled" })).toBe(
      "The request about the Android tools ended without an answer",
    );
  });

  test("says whether a message to another project was allowed, and for how long", () => {
    const message = details(messageRequest("The new address is live."));
    const ended = (label: string, allows: boolean, more = {}) =>
      endedWords({ details: message, outcome: "answered", choice: { label, allows }, ...more });
    expect(ended("Allow once", true)).toBe("You allowed the message to The website once");
    expect(ended("Always allow", true)).toBe("You allowed messages with The website for good");
    expect(ended("Deny", false)).toBe("You did not allow the message to The website");
    expect(ended("Deny", false, { instead: "Wait until Monday" })).toBe(
      "You did not allow the message to The website: “Wait until Monday”",
    );
    expect(ended("For a week", true)).toBe("You allowed the message to The website: “For a week”");
    expect(endedWords({ details: message, outcome: "cancelled" })).toBe(
      "The request about the message to The website ended without an answer",
    );
  });

  test("says what the person did in one sentence", () => {
    expect(chose("Allow once", true)).toBe("You allowed a command once");
    expect(chose("Allow for this session", true)).toBe("You allowed a command for this session");
    expect(chose("Deny", false)).toBe("You denied a command");
    expect(chose("Deny and stop", false)).toBe("You denied a command and stopped the turn");
    expect(chose("Deny — No", false)).toBe("You denied a command");
    expect(
      endedWords({
        details: approval,
        outcome: "answered",
        choice: { label: "Deny", allows: false },
        instead: "Use pnpm",
      }),
    ).toBe("You denied a command: “Use pnpm”");
    expect(chose("Allow — Yes, and tests", true)).toBe(
      "You allowed a command: “Allow — Yes, and tests”",
    );
    expect(endedWords({ details: questions, outcome: "answered", answers: [] })).toBe(
      "You answered 2 questions",
    );
    expect(
      endedWords({ details: questions, outcome: "dismissed", answeredBy: { session: "b" } }),
    ).toBe("Dismissed 2 questions");
    const secret = details(secretRequest());
    const key = {
      ...secret,
      mcp: { name: "notes", scope: "project" as const, variable: "NOTES_KEY" },
    };
    expect(endedWords({ details: key, outcome: "cancelled" })).toBe("NOTES_KEY request cancelled");
    expect(endedWords({ details: { ...key, mcpSaveFailed: true }, outcome: "cancelled" })).toBe(
      "NOTES_KEY could not be saved",
    );
    expect(endedWords({ details: secret, outcome: "answered" })).toBe("You gave a secret");
    expect(endedWords({ details: secret, outcome: "declined" })).toBe("You did not give a secret");
    const trust = details(trustRequest());
    expect(endedWords({ details: trust, outcome: "answered", trusted: false })).toBe(
      "You did not trust a folder",
    );
    expect(endedWords({ details: trust, outcome: "cancelled" })).toBe(
      "The request about a folder ended without an answer",
    );
  });
});

describe("closing a request with an answer", () => {
  test("an approval keeps the choice's label and whether it allows", () => {
    const approval = details(approvalRequest());
    expect(closeRecord(approval, { kind: "approval", choice: "deny" })).toEqual({
      details: approval,
      outcome: "answered",
      choice: { label: "Deny", allows: false },
    });
    expect(closeRecord(approval, { kind: "approval", choice: "other" })).toBeNull();
    const instead = "Use pnpm";
    expect(closeRecord(approval, { kind: "approval", choice: "deny", instead })).toMatchObject({
      instead,
    });
    expect(closeRecord(approval, { kind: "approval", choice: "once", instead })).toBeNull();
    expect(closeRecord(approval, { kind: "trust", trusted: true })).toBeNull();
  });

  test("a question keeps its answers, or is dismissed", () => {
    const question = details(questionRequest());
    const answers = [
      { chosen: ["Loop"], written: null },
      { chosen: [], written: "my own" },
    ];
    expect(closeRecord(question, { kind: "question", answers })).toEqual({
      details: question,
      outcome: "answered",
      answers,
    });
    expect(closeRecord(question, { kind: "question", answers: null })?.outcome).toBe("dismissed");
    expect(closeRecord(question, { kind: "question", answers: answers.slice(1) })).toBeNull();
  });

  test("a secret keeps only whether it was given", () => {
    const secret = details(secretRequest());
    const given = closeRecord(secret, { kind: "secret", value: "hunter2" });
    expect(given).toEqual({ details: secret, outcome: "answered" });
    expect(JSON.stringify(given)).not.toContain("hunter2");
    expect(closeRecord(secret, { kind: "secret", value: null })?.outcome).toBe("declined");
  });

  test("trust keeps the answer", () => {
    const trust = details(trustRequest());
    expect(closeRecord(trust, { kind: "trust", trusted: false })).toEqual({
      details: trust,
      outcome: "answered",
      trusted: false,
    });
  });
});

test("a replacement whose place is not known is shown line by line", () => {
  const removed = ["export function multiply(a, b) {", "  return a * b;", "}"];
  const added = [...removed, "", "export function subtract(a, b) {", "  return a - b;", "}"];
  const replacement = {
    oldStart: 0,
    newStart: 0,
    lines: [
      ...removed.map((text) => ({ kind: "removed" as const, text })),
      ...added.map((text) => ({ kind: "added" as const, text })),
    ],
  };
  const [shown] = shownHunks([replacement]);
  expect(shown!.lines.map((line) => line.kind)).toEqual([
    "context",
    "context",
    "context",
    "added",
    "added",
    "added",
    "added",
  ]);
  const placedHunk = { oldStart: 4, newStart: 4, lines: replacement.lines };
  expect(shownHunks([placedHunk])).toEqual([placedHunk]);
});
