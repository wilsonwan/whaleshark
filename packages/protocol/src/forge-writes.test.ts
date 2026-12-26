import { byteLength } from "./worktrees.ts";
import { expect, test } from "vite-plus/test";
import {
  encodeMessage,
  forgeCommentFooter,
  maxForgeCommentLength,
  methods,
  methodExamples,
} from "./index.ts";

const max = Number.MAX_SAFE_INTEGER;
const top = 2 ** 31 - 1;
const points = (n: number) => "🌊".repeat(n);
const target = { project: points(200) };
const repository = { forge: "github", owner: points(39), name: points(100) };
const login = points(39);
const destination = { target, repository, login };
const item = { ...destination, number: top };
const create = methods["forge.createIssue"];
const edit = methods["forge.editIssue"];
const state = methods["forge.setIssueState"];
const comment = methods["forge.addComment"];
const names = (count: number, length: number) =>
  Array.from({ length: count }, (_, i) => String.fromCodePoint(0x10000 + i) + points(length - 1));
const input = {
  ...destination,
  title: points(256),
  body: "\u0001".repeat(65536),
  labels: names(50, 100),
  assignees: names(10, 39),
  parent: top,
  milestone: top,
};

test("write destinations, nested fields and issue numbers are checked before use", () => {
  expect(create.params.parse(input)).toEqual(input);
  for (const extra of [
    { target: {} },
    { target: { session: "" } },
    { target: { project: points(201) } },
    { target: { session: points(201) } },
    { target: { session: "s\0" } },
    { repository: null },
    ...[
      { forge: "gitlab" },
      { owner: "" },
      { owner: "\0" },
      { owner: points(40) },
      { name: points(101) },
      { name: "" },
      { name: "n\0" },
    ].map((fields) => ({ repository: { ...repository, ...fields } })),
    ...["", "\0", "t\n", points(40)].map((login) => ({ login })),
  ])
    expect(create.params.safeParse({ ...input, ...extra }).success).toBe(false);
  for (const n of [0, top + 1, 1.1, "1", -1]) {
    for (const field of ["parent", "milestone"])
      expect(create.params.safeParse({ ...input, [field]: n }).success).toBe(false);
    expect(
      state.params.safeParse({ ...item, state: "closed", reason: "duplicate", duplicateOf: n })
        .success,
    ).toBe(false);
    for (const op of ["forge.addSubIssue", "forge.removeSubIssue"] as const) {
      const params = methods[op].params;
      expect(params.safeParse({ ...item, child: n }).success).toBe(false);
      expect(params.safeParse({ ...item, number: n, child: 1 }).success).toBe(false);
    }
  }
  for (const op of ["forge.addSubIssue", "forge.removeSubIssue"] as const) {
    const params = methods[op].params;
    expect(params.safeParse({ ...item, child: top }).success).toBe(false);
    expect(params.parse({ ...item, child: 1 }).child).toBe(1);
  }
});

test("raw and trimmed titles, empty descriptions, exact edits and distinct full replacements", () => {
  const update = { ...item, expectedUpdatedAt: max };
  expect(edit.params.parse({ ...update, body: "" }).body).toBe("");
  expect(edit.params.parse({ ...update, expectedUpdatedAt: 0, title: " hi " }).title).toBe("hi");
  for (const change of [
    {},
    ...[-1, max + 1, 1.2, "1", undefined].map((expectedUpdatedAt) => ({
      expectedUpdatedAt,
      title: "hi",
    })),
  ])
    expect(edit.params.safeParse({ ...update, ...change }).success).toBe(false);
  for (const extra of [
    ...[
      "",
      " \t",
      " " + input.title,
      points(257),
      "x\0",
      "x\r",
      "x\n",
      "x\u0085y",
      "x\u2028y",
      "x\u2029y",
    ].map((title) => ({ title })),
    { body: input.body + "x" },
    { body: "\0" },
  ]) {
    expect(create.params.safeParse({ ...input, ...extra }).success).toBe(false);
    expect(edit.params.safeParse({ ...update, ...extra }).success).toBe(false);
  }
  for (const labels of [[""], [" "], ["a\0"], ["a", "A"], [points(101)], names(51, 1), [{}]])
    expect(methods["forge.setLabels"].params.safeParse({ ...item, labels }).success).toBe(false);
  for (const assignees of [[""], ["\t"], ["a", "A"], [points(40)], names(11, 1), [null]])
    expect(methods["forge.setAssignees"].params.safeParse({ ...item, assignees }).success).toBe(
      false,
    );
  expect(
    create.params.parse({ ...input, assignees: [], labels: [], milestone: null, parent: null })
      .labels,
  ).toEqual([]);
});

test("only a close takes a reason and only a duplicate needs another issue", () => {
  const closed = { ...item, state: "closed" };
  expect(state.params.parse(closed)).toEqual(closed);
  expect(state.params.parse({ ...closed, reason: "duplicate", duplicateOf: 1 }).duplicateOf).toBe(
    1,
  );
  for (const extra of [
    { state: "merged" },
    { reason: "done" },
    { state: "open", reason: "completed" },
    { duplicateOf: 1 },
    { reason: "duplicate" },
    { reason: "duplicate", duplicateOf: top },
    { reason: "not-planned", duplicateOf: 1 },
  ])
    expect(state.params.safeParse({ ...closed, ...extra }).success).toBe(false);
});

test("comments reserve two line feeds and the footer before normalisation", () => {
  expect(maxForgeCommentLength).toBe(65503);
  for (const body of [points(65503), "\t\r\nok", "a\n\n" + forgeCommentFooter])
    expect(comment.params.parse({ ...item, body }).body).toBe(body);
  for (const body of [
    "",
    " \t\r\n",
    forgeCommentFooter,
    "\n" + forgeCommentFooter + " \n",
    "a\0",
    "a\u0001",
    "x\u007f",
    "x\u009f",
    "\ud800",
    "\udfff",
    points(65504),
    " ".repeat(65503) + "a",
    points(65536),
  ]) {
    expect(comment.params.safeParse({ ...item, body }).success).toBe(false);
    expect(state.params.safeParse({ ...item, state: "open", comment: body }).success).toBe(false);
  }
  const old = methods["forge.comment"].result.parse(methodExamples["forge.comment"].result[0]);
  expect(old.comment.fromApp).toBeUndefined();
  expect(comment.result.safeParse({ comment: { ...old.comment, fromApp: 1 } }).success).toBe(false);
});

test("run actions take only canonical ids and reruns require a boolean", () => {
  for (const op of ["forge.rerunRun", "forge.approveRun", "forge.cancelRun"] as const) {
    const params = methods[op].params;
    const valid = {
      ...destination,
      headCommit: "a".repeat(40),
      failedOnly: false,
      run: "9".repeat(40),
    };
    expect(params.parse(valid).run).toBe(valid.run);
    for (const run of [0, 1, "", "0", "01", "1e3", "1.2", "1\0", "1\n", "9".repeat(41), "-1"])
      expect(params.safeParse({ ...valid, run }).success).toBe(false);
    if (op === "forge.approveRun")
      for (const headCommit of [undefined, "", "abc", "z".repeat(40)])
        expect(params.safeParse({ ...valid, headCommit }).success).toBe(false);
    if (op === "forge.rerunRun")
      for (const failedOnly of [undefined, 0, "true"])
        expect(params.safeParse({ ...valid, failedOnly }).success).toBe(false);
  }
});

test("escaped requests and results stay under a MiB in frames and enforce the byte boundary", () => {
  const issue = create.result.parse(methodExamples["forge.createIssue"].result[0]).issue;
  const escaped = (n: number) => "\u0001".repeat(n);
  const result = {
    issue: {
      ...issue,
      title: escaped(300),
      labels: Array(20).fill({ name: escaped(100), description: escaped(200), color: null }),
    },
    parentFailed: escaped(1000),
    metadataFailed: escaped(1000),
  };
  for (const field of ["parentFailed", "metadataFailed"])
    expect(create.result.safeParse({ ...result, [field]: escaped(1001) }).success).toBe(false);
  const note = comment.result.parse(methodExamples["forge.addComment"].result[0]).comment;
  for (const frame of [
    { type: "request", id: max, method: "forge.createIssue", params: create.params.parse(input) },
    {
      type: "request",
      id: max,
      method: "forge.addComment",
      params: comment.params.parse({ ...item, body: points(65503) }),
    },
    { type: "reply", id: max, result: create.result.parse(result) },
    {
      type: "reply",
      id: max,
      result: comment.result.parse({ comment: { ...note, body: escaped(65536) } }),
    },
  ] as const)
    expect(encodeMessage(frame).length).toBeLessThan(1024 * 1024);
  for (const [schema, fields] of [
    [create.params, input],
    [create.result, result],
  ] as const) {
    const padding = "x".repeat(
      1024 * 1024 - byteLength(JSON.stringify({ ...fields, padding: "" })),
    );
    expect(schema.safeParse({ ...fields, padding }).success).toBe(true);
    expect(schema.safeParse({ ...fields, padding: padding + "x" }).success).toBe(false);
  }
});
