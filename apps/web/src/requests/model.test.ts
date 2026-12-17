import { describe, expect, test } from "vite-plus/test";
import type { RequestItem } from "../timeline/model";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import {
  approvalChoices,
  closeRecord,
  requestTitle,
  type ApprovalDetails,
  type RequestRecord,
  shownHunks,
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
  test("an approval has its own; the other kinds say what they are", () => {
    expect(requestTitle(approvalRequest("r", { title: "Edit 2 files" }))).toBe("Edit 2 files");
    const questions = questionRequest();
    expect(requestTitle(questions)).toBe("The agent has questions");
    expect(requestTitle({ ...questions, questions: [questions.questions[0]] })).toBe(
      "The agent has a question",
    );
    expect(requestTitle(secretRequest())).toBe("Secret requested");
    expect(requestTitle(trustRequest())).toBe("Trust this folder?");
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
