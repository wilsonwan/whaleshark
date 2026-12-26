import { expect, test } from "vite-plus/test";
import type { Row } from "./navigation";
import { mergeBlockers, rowDescription, rowMarks, rowName, stateWords } from "./row-words";

const counts = { passed: 1, failed: 0, pending: 0, skipped: 0 };
const pull = (fields: object = {}) =>
  ({
    number: 5,
    title: "Add a page",
    state: "open",
    mergeable: "clean",
    review: null,
    checks: { summary: "passed", counts },
    author: { login: "ada" },
    assignees: [],
    labels: [],
    sessions: [],
    comments: 2,
    ...fields,
  }) as unknown as Row;
const issue = (fields: object = {}) =>
  ({
    number: 7,
    title: "It fails",
    state: "open",
    stateReason: null,
    author: null,
    assignees: [{ login: "bob" }],
    assigneesMore: true,
    labels: [{ name: "bug" }, { name: "web" }],
    comments: 1,
    ...fields,
  }) as unknown as Row;
const run = (fields: object = {}) =>
  ({
    number: 9,
    title: "Add a page",
    status: "completed",
    result: "timed-out",
    workflow: "Checks",
    branch: "page",
    event: "pull_request",
    actor: { login: "ada" },
    ...fields,
  }) as unknown as Row;
test("held checks and runs ask for a yes in amber", () => {
  const row = pull({ checks: { summary: "failed", counts: { ...counts, failed: 1 }, held: 1 } });
  expect(rowMarks(row)).toMatchObject([
    { words: "Waits for your yes", color: "text-appr-badge-fg" },
  ]);
  expect(stateWords(run({ result: "needs-action" }))).toBe("Waits for your yes");
});

const name = (row: Row, asked = false, unread = false) =>
  rowName(row, { project: "shop", asked, unread });
const words = (row: Row, asked = false) => rowMarks(row, asked).map((mark) => mark.words);

test("the name of a row says everything its icons show", () => {
  expect(name(pull({ review: "approved" }))).toBe(
    "#5 · Add a page · ready to merge · approved · checks passed · shop",
  );
  expect(name(pull({ review: "required" }), true, true)).toBe(
    "#5 · Add a page · open · your review is asked for · checks passed · unread · shop",
  );
  expect(name(pull({ mergeable: "behind", review: "required" }))).toBe(
    "#5 · Add a page · open · checks passed · behind the base branch · waits for a review · shop",
  );
  expect(name(issue())).toBe("#7 · It fails · open · 1 comment · shop");
  expect(name(run())).toBe("#9 · Add a page · timed out · shop");
});

test("only what says something has an icon", () => {
  const failed = { summary: "failed", counts: { ...counts, failed: 2 } };
  expect(
    words(pull({ mergeable: "conflicting", checks: failed, review: "changes-requested" })),
  ).toEqual(["conflicts", "changes asked for", "2 checks failed"]);
  expect(words(pull({ checks: { summary: "none", counts } }))).toEqual([]);
  expect(words(pull({ state: "merged", mergeable: "conflicting", checks: failed }), true)).toEqual(
    [],
  );
  expect(words(issue({ comments: 0 }))).toEqual([]);
  expect(words(run())).toEqual([]);
});

test("a closed issue says when it was not planned, and a run says how it ended", () => {
  expect(stateWords(issue({ state: "closed", stateReason: "completed" }))).toBe("closed");
  expect(stateWords(issue({ state: "closed", stateReason: "not-planned" }))).toBe(
    "closed as not planned",
  );
  expect(stateWords(run({ status: "running", result: null }))).toBe("running");
});

test("the description adds the people, labels and sessions", () => {
  expect(rowDescription(pull(), ["Fix it"])).toBe("by ada. Session: Fix it");
  expect(rowDescription(issue(), [])).toBe(
    "by ghost. Assigned to bob and others. Labels: bug, web",
  );
  expect(rowDescription(run(), [])).toBe("Checks · page · pull request. by ada");
});

test("a blocked pull request names what GitHub may wait for", () => {
  const blockers = (fields: object) => mergeBlockers(pull(fields) as never);
  expect(blockers({})).toEqual([]);
  expect(
    blockers({ checks: { summary: "failed", held: 1, counts: { ...counts, failed: 1 } } }),
  ).toEqual(["Waits for your yes"]);
  expect(blockers({ review: "required", checks: { summary: "failed", counts } })).toEqual([
    "Checks failed",
    "It needs an approval",
  ]);
});
