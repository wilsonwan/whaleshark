import { expect, test } from "vite-plus/test";
import { encodeMessage, forgeCommentFooter, methods, methodExamples } from "./index.ts";
import { byteLength } from "./worktrees.ts";

const top = 2 ** 31 - 1;
const max = Number.MAX_SAFE_INTEGER;
const points = (n: number) => "🌊".repeat(n);
const item = {
  target: { session: points(200) },
  repository: { forge: "github", owner: points(39), name: points(100) },
  login: points(39),
  number: top,
};
const commit = "F".repeat(64);
const line = { path: '"'.repeat(4096), side: "old", startLine: 1, line: top, body: points(65503) };
const review = { ...item, commit, event: "comment", body: line.body, comments: [line] };
const thread = "A-b_=".repeat(40);
const merge = { ...item, method: "squash", expectedHead: commit };
const edit = { ...item, expectedUpdatedAt: max };
const ops = [
  "forge.lineComment",
  "forge.reply",
  "forge.review",
  "forge.resolveThread",
  "forge.editPullRequest",
  "forge.requestReviews",
  "forge.setDraft",
  "forge.revertPullRequest",
  "forge.updateBranch",
  "forge.merge",
  "forge.setAutoMerge",
  "forge.setPullRequestState",
] as const;

test("every pull write checks the destination, number, and byte budget in both directions", () => {
  for (const op of ops) {
    const schema = methods[op];
    const examples = methodExamples[op];
    const params = { ...schema.params.parse(examples.params[0]), ...item };
    expect(schema.params.parse(params)).toEqual(params);
    for (const fields of [
      { target: {} },
      { target: { session: "s", project: "p" } },
      { target: { project: "\0" } },
      { target: { session: points(201) } },
      { login: "" },
      { login: "n\0" },
      { login: points(40) },
      { repository: undefined },
      ...[
        { owner: "x\0" },
        { name: "\0" },
        { owner: points(40) },
        { name: points(101) },
        { forge: "other" },
      ].map((extra) => ({ repository: { ...item.repository, ...extra } })),
      ...[0, top + 1, 1.1, "1"].map((number) => ({ number })),
    ])
      expect(schema.params.safeParse({ ...params, ...fields }).success).toBe(false);
    for (const [check, fields, limit] of [
      [schema.params, params, op === "forge.review" ? 14 : 1],
      [schema.result, schema.result.parse(examples.result[0]), 1],
    ] as const) {
      const extra = "x".repeat(
        limit * 1024 * 1024 - byteLength(JSON.stringify({ ...fields, extra: "" })),
      );
      expect(check.safeParse({ ...fields, extra }).success).toBe(true);
      expect(check.safeParse({ ...fields, extra: extra + "x" }).success).toBe(false);
    }
  }
});

test("a revert requires a title, description and draft choice and returns a new number", () => {
  const schema = methods["forge.revertPullRequest"];
  const input = { ...item, title: " Undo ", body: "", draft: false };
  expect(schema.params.parse(input).title).toBe("Undo");
  for (const patch of [
    { title: " " },
    { title: points(257) },
    { body: undefined },
    { body: "\0" },
    { draft: undefined },
    { draft: "true" },
  ])
    expect(schema.params.safeParse({ ...input, ...patch }).success).toBe(false);
  expect(schema.result.safeParse({ number: 0 }).success).toBe(false);
});

test("a review with fifty full ranges fits in a single frame, as do escaped edits, merge messages and replies", () => {
  const escaped = "\u0001".repeat(65536);
  const title = points(256);
  const request = { ...review, comments: Array(50).fill(line) };
  const comment = methods["forge.reply"].result.parse(
    methodExamples["forge.reply"].result[0],
  ).comment;
  const summary = methods["forge.setDraft"].result.parse(
    methodExamples["forge.setDraft"].result[0],
  ).pullRequest;
  for (const [method, params] of [
    ["forge.review", request],
    ["forge.lineComment", { ...item, commit, ...line }],
    ["forge.reply", { ...item, thread, body: line.body }],
    ["forge.editPullRequest", { ...edit, title, body: escaped }],
    ["forge.merge", { ...merge, title, message: escaped }],
  ] as const) {
    const frame = encodeMessage({
      id: max,
      type: "request",
      method,
      params: methods[method].params.parse(params),
    });
    expect(frame.length).toBeLessThan((method === "forge.review" ? 14 : 1) * 1024 * 1024);
  }
  for (const result of [
    methods["forge.reply"].result.parse({ comment: { ...comment, body: escaped, id: thread } }),
    methods["forge.editPullRequest"].result.parse({
      pullRequest: {
        ...summary,
        title: points(300),
        sessions: Array(10).fill(points(200)),
        labels: Array(20).fill({ name: points(100), description: points(200), color: null }),
      },
    }),
  ])
    expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(1024 * 1024);
});

test("single and nested comments share exact coordinates, safe current paths and text rules", () => {
  const single = methods["forge.lineComment"].params;
  const submit = methods["forge.review"].params;
  const invalid = [
    "",
    forgeCommentFooter,
    " \t\r\n",
    "ok\0",
    "a\u001f",
    "a\u007f",
    "\ud800",
    points(65504),
  ];
  for (const fields of [
    ...[
      "",
      "../f",
      "/a",
      "a/.git",
      "a//b",
      "a\0",
      "a\n",
      "\ud800",
      points(1024) + "x",
      "x".repeat(4097),
    ].map((path) => ({ path })),
    ...[0, -1, 1.5, top + 1].flatMap((n) => [{ line: n }, { startLine: n }]),
    { line: 1 },
    { startLine: 3, line: 2 },
    { side: "left" },
    ...invalid.map((body) => ({ body })),
  ]) {
    expect(single.safeParse({ ...item, commit, ...line, ...fields }).success).toBe(false);
    expect(submit.safeParse({ ...review, comments: [{ ...line, ...fields }] }).success).toBe(false);
  }
  for (const body of invalid) {
    expect(methods["forge.reply"].params.safeParse({ ...item, thread, body }).success).toBe(false);
    expect(submit.safeParse({ ...review, body }).success).toBe(false);
    if (body) expect(submit.safeParse({ ...review, event: "approve", body }).success).toBe(false);
  }
  expect(submit.parse({ ...review, event: "approve", body: "", comments: [] }).body).toBe("");
  for (const fields of [
    { event: "pending" },
    { event: "request-changes", body: "" },
    { comments: Array(51).fill(line) },
    { comments: null },
  ])
    expect(submit.safeParse({ ...review, ...fields }).success).toBe(false);
  expect(
    single.parse({
      ...item,
      ...line,
      commit,
      path: points(1024),
      startLine: top - 1,
      body: "\t\r\ntext",
    }).path,
  ).toBe(points(1024));
  for (const value of ["", "é", "x\0", "a/b", "a\n", thread + "x"]) {
    const input = { ...item, thread: value, resolved: true, body: "text" };
    expect(methods["forge.resolveThread"].params.safeParse(input).success).toBe(false);
    expect(methods["forge.reply"].params.safeParse(input).success).toBe(false);
  }
});

test("guard the observed head, merge choices and confirmed results", () => {
  const auto = methods["forge.setAutoMerge"];
  for (const value of [
    "f".repeat(39),
    "f".repeat(41),
    "f".repeat(63),
    commit + "f",
    "z".repeat(40),
    "\0",
    undefined,
  ]) {
    const input = {
      ...merge,
      ...review,
      ...line,
      enabled: true,
      commit: value,
      expectedHead: value,
    };
    for (const op of [
      "forge.merge",
      "forge.setAutoMerge",
      "forge.lineComment",
      "forge.review",
      "forge.updateBranch",
    ] as const)
      expect(methods[op].params.safeParse(input).success).toBe(false);
    expect(methods["forge.merge"].result.safeParse({ merged: true, commit: value }).success).toBe(
      false,
    );
  }
  for (const fields of [
    { enabled: false, method: "merge" },
    { enabled: false, expectedHead: commit },
    { enabled: true, method: "merge" },
    { enabled: true, expectedHead: commit },
    { enabled: true, expectedHead: commit, method: "auto" },
    { enabled: 1 },
  ])
    expect(auto.params.safeParse({ ...item, ...fields }).success).toBe(false);
  for (const autoMerge of [
    { enabled: true, method: null },
    { enabled: false, method: "merge" },
  ])
    expect(auto.result.safeParse({ autoMerge }).success).toBe(false);
  for (const fields of [
    { method: "auto" },
    { method: "rebase", title: "Title" },
    { method: "rebase", message: "" },
  ])
    expect(methods["forge.merge"].params.safeParse({ ...merge, ...fields }).success).toBe(false);
  expect(methods["forge.merge"].params.parse({ ...merge, method: "rebase" }).method).toBe("rebase");
  expect(methods["forge.merge"].result.safeParse({ merged: false, commit: null }).success).toBe(
    false,
  );
  expect(methods["forge.updateBranch"].result.safeParse({ accepted: false }).success).toBe(false);
  expect(
    methods["forge.setPullRequestState"].params.safeParse({ ...item, state: "merged" }).success,
  ).toBe(false);
  expect(
    methods["forge.review"].result.safeParse({ review: { state: "pending", submittedAt: 0 } })
      .success,
  ).toBe(false);
});

test("edits and merges count raw titles and preserve descriptions", () => {
  const change = methods["forge.editPullRequest"].params;
  const combine = methods["forge.merge"].params;
  expect(change.safeParse(edit).success).toBe(false);
  expect(change.parse({ ...edit, body: "" }).body).toBe("");
  expect(combine.parse({ ...merge, title: " hi ", message: "\n " }).title).toBe("hi");
  for (const expectedUpdatedAt of [-1, 1.2, max + 1, undefined])
    expect(change.safeParse({ ...edit, body: "", expectedUpdatedAt }).success).toBe(false);
  for (const title of [
    "",
    " \t",
    points(257),
    " " + points(256),
    "x\0",
    "x\n",
    "x\r",
    "x\u0085",
    "x\u2028",
    "x\u2029",
  ]) {
    expect(change.safeParse({ ...edit, title }).success).toBe(false);
    expect(combine.safeParse({ ...merge, title }).success).toBe(false);
  }
  for (const body of ["x\0", points(65537)]) {
    expect(change.safeParse({ ...edit, body }).success).toBe(false);
    expect(combine.safeParse({ ...merge, message: body }).success).toBe(false);
  }
});

test("thread writes reject redacted ids without changing comment reads", () => {
  for (const thread of [
    "ghp_example",
    "gho_example",
    "ghu_example",
    "ghs_example",
    "ghr_example",
    "node_GitHub_PAT_example",
  ]) {
    const params = { ...item, thread, body: "Note", resolved: true };
    expect(methods["forge.reply"].params.safeParse(params).success).toBe(false);
    expect(methods["forge.resolveThread"].params.safeParse(params).success).toBe(false);
    expect(
      methods["forge.comment"].params.safeParse({ target: item.target, id: thread }).success,
    ).toBe(true);
  }
});

test("review requests take up to twenty distinct logins and team slugs", () => {
  const check = (reviewers: string[], teams: string[]) =>
    methods["forge.requestReviews"].params.safeParse({ ...item, remove: false, reviewers, teams })
      .success;
  expect(check(["sky"], ["sky"])).toBe(true);
  expect(check([], [])).toBe(false);
  expect(check(["sky", "Sky"], [])).toBe(false);
  expect(check([], ["web", "WEB"])).toBe(false);
  expect(check(["sky"], ["org/web"])).toBe(false);
  expect(
    check(
      Array.from({ length: 20 }, (_, i) => "a" + i),
      ["web"],
    ),
  ).toBe(false);
});

test("a stack confirms distinct pulls through the selection with at most one successor", () => {
  const preview = methods["forge.previewStackMerge"];
  const mergeStack = methods["forge.mergeStack"];
  const plan = preview.result.parse(methodExamples["forge.previewStackMerge"].result[0]);
  const request = mergeStack.params.parse(methodExamples["forge.mergeStack"].params[0]);
  expect(preview.params.parse(item)).toEqual(item);
  expect(preview.params.safeParse({ ...item, login: "" }).success).toBe(false);
  expect(request.layers).toEqual(plan.layers);
  const first = plan.layers[0]!;
  const ten = Array.from({ length: 10 }, (_, i) => ({
    ...first,
    number: i + 1,
    base: "branch-" + i,
    head: "branch-" + (i + 1),
  }));
  expect(preview.result.safeParse({ ...plan, layers: ten }).success).toBe(true);
  for (const layers of [
    [first],
    [first, { ...first, base: first.head }],
    [first, { ...first, number: 2, base: "unrelated" }],
    [...ten, { ...first, number: 11, base: "branch-10" }],
    [{ ...first, headCommit: "bad" }, ...plan.layers.slice(1)],
    plan.layers.toReversed(),
  ]) {
    expect(preview.result.safeParse({ ...plan, layers }).success).toBe(false);
    expect(mergeStack.params.safeParse({ ...request, layers }).success).toBe(false);
  }
  for (const change of [{ method: "squash" }, { number: 43 }, { method: "rebase" }])
    expect(mergeStack.params.safeParse({ ...request, ...change }).success).toBe(false);
  const valid = (status: string, message?: string) =>
    mergeStack.result.safeParse({ steps: [{ number: 1, action: "merge", status, message }] })
      .success;
  for (const status of ["failed", "uncertain"]) {
    expect(valid(status)).toBe(false);
    expect(valid(status, " ")).toBe(false);
    expect(valid(status, "Stopped.")).toBe(true);
  }
  expect(valid("done")).toBe(true);
  expect(valid("skipped")).toBe(true);
  expect(valid("queued")).toBe(false);
});
