import {
  forgeCommentFooter,
  maxForgeCommentLength,
  methodExamples,
  methods,
} from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { initial, posted, prepare, rebase, type Draft, type Form } from "./draft";
import { createMockForgeSource } from "./mock-source";

const { issue, repository } = methods["forge.issue"].result.parse(
  methodExamples["forge.issue"].result[0],
);
const checks = { repository, login: "ada" };
const points = (n: number) => "🐳".repeat(n);
const names = (count: number) => Array.from({ length: count }, (_, i) => "n" + i);
const max = String(2 ** 31 - 1);

function valid(form: Form, values: Partial<Draft>) {
  const draft = { ...initial(form, issue), ...values };
  return typeof prepare(form, draft, form === "createIssue" ? undefined : issue) === "function";
}

test("raw title and body limits count code points and whitespace, before trimming", () => {
  for (const form of ["createIssue", "editIssue"] as const) {
    for (const title of [
      "",
      " \t",
      " " + points(256),
      ...["\0", "\r", "\n", "\u0085", "\u2028", "\u2029"].map((c) => "a" + c + "b"),
    ])
      expect(valid(form, { title, body: "new" })).toBe(false);
    expect(valid(form, { title: "a", body: "" })).toBe(true);
    expect(valid(form, { title: points(256), body: points(65536) })).toBe(true);
    expect(valid(form, { title: "a", body: points(65536) + " " })).toBe(false);
    expect(valid(form, { title: "a", body: "a\0" })).toBe(false);
  }
});

test("both comment fields reserve the footer and require valid text apart from final footers", () => {
  expect(maxForgeCommentLength).toBe(65503);
  for (const form of ["addComment", "setIssueState"] as const) {
    expect(valid(form, { body: "" })).toBe(form === "setIssueState");
    for (const body of [
      " ",
      "\t\n",
      forgeCommentFooter,
      "  \r\n" + forgeCommentFooter + "\n" + forgeCommentFooter,
      "x\0",
      "x\u0085",
      "x\ud800",
      "x\udfff",
      points(65503) + " ",
    ])
      expect(valid(form, { body })).toBe(false);
    for (const body of [points(65503), "a\t\r\n" + forgeCommentFooter, "x"])
      expect(valid(form, { body })).toBe(true);
  }
});

test("labels and logins enforce each length and distinct count for creation and replacement", () => {
  for (const form of ["createIssue", "setLabels"] as const) {
    expect(valid(form, { title: "a", labels: [...names(49), points(100)] })).toBe(true);
    for (const labels of [names(51), [points(101)], [""], [" "], ["a\0"], ["a", "A"]])
      expect(valid(form, { title: "a", labels })).toBe(false);
    expect(valid(form, { title: "a", label: "unfinished" })).toBe(false);
  }
  for (const form of ["createIssue", "setAssignees"] as const) {
    expect(valid(form, { title: "a", assignees: [...names(9), points(39)] })).toBe(true);
    for (const assignees of [names(11), [points(40)], [""], [" "], ["a\0"], ["a\t"], ["a", "A"]])
      expect(valid(form, { title: "a", assignees })).toBe(false);
    expect(valid(form, { title: "a", assignee: "unfinished" })).toBe(false);
  }
});

test("only complete replacements can clear or replace incomplete lists", () => {
  const partial = { ...issue, labelsMore: true, assigneesMore: true };
  for (const form of ["setLabels", "setAssignees"] as const) {
    const key = form === "setLabels" ? "labels" : "assignees";
    expect(initial(form, issue)[key]).not.toHaveLength(0);
    const empty = initial(form, partial);
    expect(empty[key]).toEqual([]);
    for (const values of [[], ["only"]]) {
      const replacement = { ...empty, [key]: values };
      expect(prepare(form, replacement, partial)).toBeTypeOf("string");
      expect(prepare(form, { ...replacement, complete: true }, partial)).toBeTypeOf("function");
    }
  }
});

test("all four number inputs require positive 32-bit integers, with neither self-links nor self-duplicates", () => {
  for (const value of ["1", max, "0", "2147483648", "1.5", "1e2", "1\0", "-1"]) {
    const allowed = value === "1" || value === max;
    expect(valid("createIssue", { title: "a", milestone: value })).toBe(allowed);
    expect(valid("setMilestone", { milestone: value })).toBe(allowed);
    expect(valid("createIssue", { title: "a", related: value })).toBe(allowed);
    expect(valid("addSubIssue", { related: value })).toBe(allowed);
    expect(valid("setIssueState", { reason: "duplicate", related: value })).toBe(allowed);
  }
  for (const related of ["", String(issue.number)]) {
    expect(valid("setIssueState", { reason: "duplicate", related })).toBe(false);
    expect(valid("addSubIssue", { related })).toBe(false);
  }
});

test("a close omits unrelated fields and a posted comment cannot be sent twice", async () => {
  const forge = createMockForgeSource("sample");
  const send = vi.spyOn(forge, "setIssueState");
  const draft = { ...initial("setIssueState"), body: "hello", related: "2" };
  const request = prepare("setIssueState", posted(draft), issue);
  if (typeof request === "string") throw Error(request);
  await request(forge, checks);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    ...checks,
    number: issue.number,
    state: "closed",
    reason: "completed",
  });
  const duplicate = prepare("setIssueState", { ...draft, reason: "duplicate" }, issue);
  if (typeof duplicate === "string") throw Error(duplicate);
  await duplicate(forge, checks);
  expect(send).toHaveBeenLastCalledWith({
    ...checks,
    number: issue.number,
    state: "closed",
    reason: "duplicate",
    duplicateOf: 2,
    comment: "hello",
  });
});

test("edits carry the original timestamp and omit unchanged and cut fields", async () => {
  const forge = createMockForgeSource("sample");
  const send = vi.spyOn(forge, "editIssue");
  const draft = initial("editIssue", issue);
  expect(prepare("editIssue", draft)).toBeTypeOf("string");
  expect(prepare("editIssue", draft, issue)).toBeTypeOf("string");
  expect(prepare("editIssue", { ...draft, title: " " + draft.title + " " }, issue)).toBeTypeOf(
    "string",
  );
  const cut = { ...issue, cut: true };
  expect(prepare("editIssue", { ...draft, body: "change" }, cut)).toBeTypeOf("string");
  for (const patch of [{ title: "trimmed" }, { body: "" }, { title: "new", body: "edited" }]) {
    const input = { ...draft, ...patch, ...(patch.title && { title: " " + patch.title + " " }) };
    const request = prepare("editIssue", input, patch.body === undefined ? cut : issue);
    if (typeof request === "string") throw Error(request);
    await request(forge, checks);
    expect(send).toHaveBeenLastCalledWith({
      ...checks,
      number: issue.number,
      expectedUpdatedAt: issue.updatedAt,
      ...patch,
    });
  }
});

test("explicitly rebasing keeps edits and takes untouched text from the new version", () => {
  const draft = initial("editIssue", issue);
  const next = { ...issue, title: "theirs", body: "theirs" };
  expect(rebase({ ...draft, title: "mine" }, issue, next)).toMatchObject({
    title: "mine",
    body: "theirs",
  });
  expect(rebase({ ...draft, body: "mine" }, issue, next)).toMatchObject({
    title: "theirs",
    body: "mine",
  });
  expect(rebase(draft, { ...issue, cut: true, body: "partial" }, next).body).toBe("theirs");
});

test("an edit identical to the next cut excerpt is still an edit", () => {
  const cut = { ...issue, cut: true, body: "mine" };
  const changes = { ...initial("editIssue", issue), title: "new", body: "mine" };
  const compared = rebase(changes, issue, cut);
  expect(prepare("editIssue", compared, cut)).toBeTypeOf("string");
  expect(rebase(compared, cut, { ...issue, body: "mine and more" }).body).toBe("mine");
});
