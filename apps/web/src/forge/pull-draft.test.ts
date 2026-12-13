import { forgeCommentFooter, methodExamples, methods } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import {
  canStage,
  compare,
  latest,
  newPullEdit,
  pullRequestFor,
  type PullEdit,
} from "./pull-draft";
import { classifyFailure } from "./work";

const { repository, pullRequest: sample } = methods["forge.pullRequest"].result.parse(
  methodExamples["forge.pullRequest"].result[0],
);
const p = {
  ...sample,
  state: "open" as const,
  mergeable: "unknown" as const,
  autoMerge: false,
  viewer: { canEdit: true, canReview: true, canMerge: true },
};
const destination = { repository, number: p.number, login: "ada" };
const ready = (edit: PullEdit, current = p) =>
  pullRequestFor(edit, current, destination, "project");
const commit = p.headCommit;
const anchor = { path: "new.ts", side: "new" as const, line: 2, startLine: 1 };
const comment = { ...anchor, commit, body: "keep" };
test("the fiftieth pending line fits and a different head, a retired review or a fifty-first never does", () => {
  const review = newPullEdit("review", p);
  review.draft.body = "review";
  review.draft.comments = Array.from({ length: 49 }, () => comment);
  expect(canStage(review, commit)).toBe(true);
  expect(canStage(review, "other")).toBe(false);
  expect(canStage({ ...review, retired: true }, commit)).toBe(false);
  review.draft.comments.push(comment);
  expect(ready(review)).toBeTruthy();
  expect(canStage(review, commit)).toBe(false);
  review.draft.comments.push(comment);
  expect(ready(review)).toBeUndefined();
});
test("a new head needs both explicit comparison and fresh anchors", () => {
  const review = newPullEdit("review", p);
  review.draft.body = "summary";
  review.draft.comments = [comment];
  const next = { ...p, headCommit: "f".repeat(64) };
  const compared = latest(review, next);
  expect(compare(review, next)).toBe(true);
  expect(compared.draft.comments).toEqual([comment]);
  expect(ready(compared, next)).toBeUndefined();
  const line = newPullEdit("lineComment", p, undefined, anchor);
  line.draft.body = "line";
  expect(ready(line, next)).toBeUndefined();
  expect(ready(latest(line, next), next)).toBeUndefined();
  expect(ready(latest(line, next, { ...anchor, path: "renamed.ts" }), next)?.params).toEqual({
    ...destination,
    ...anchor,
    path: "renamed.ts",
    commit: next.headCommit,
    body: "line",
  });
});
test("the form checks raw limits and trims only supplied titles", () => {
  for (const form of ["editPullRequest", "merge"] as const) {
    const edit = newPullEdit(form, p, form === "merge" ? "merge" : undefined);
    edit.draft.title = " " + "🌊".repeat(255);
    edit.draft.body = "🌊".repeat(65536);
    expect(ready(edit)?.params).toMatchObject({ title: "🌊".repeat(255) });
    edit.draft.title += " ";
    expect(ready(edit)).toBeUndefined();
    edit.draft.title = "simple";
    edit.draft.body += " ";
    expect(ready(edit)).toBeUndefined();
  }
  const edit = newPullEdit("editPullRequest", p);
  edit.draft.body = "new";
  expect(ready(edit)?.params).toEqual({
    ...destination,
    body: "new",
    expectedUpdatedAt: p.updatedAt,
  });
  expect(ready(edit, { ...p, viewer: { ...p.viewer, canEdit: false } })).toBeUndefined();
});
test("only an offered method can be used and a changed base must be accepted again", () => {
  for (const form of ["merge", "setAutoMerge"] as const) {
    const edit = newPullEdit(form, p, "merge");
    expect(ready(edit)?.params).toEqual({
      ...destination,
      method: "merge",
      expectedHead: commit,
      ...(form === "setAutoMerge" && { enabled: true }),
    });
    for (const patch of [
      { base: "other" },
      { mergeMethods: ["squash" as const] },
      { viewer: { ...p.viewer, canMerge: false } },
    ])
      expect(ready(edit, { ...p, ...patch })).toBeUndefined();
  }
  const auto = newPullEdit("setAutoMerge", p, "merge");
  expect(pullRequestFor(auto, { ...p, autoMerge: true }, destination, "p")).toBeUndefined();
  expect(pullRequestFor(auto, { ...p, mergeable: "clean" }, destination, "p")).toBeUndefined();
});
test("review permissions and valid non-footer text are checked on every draft", () => {
  const review = newPullEdit("review", p);
  review.draft.event = "approve";
  expect(ready(review)).toBeTruthy();
  expect(ready(review, { ...p, viewer: { ...p.viewer, canReview: false } })).toBeUndefined();
  for (const edit of [
    newPullEdit("pullComment", p),
    newPullEdit("lineComment", p, undefined, anchor),
    review,
    newPullEdit(`reply:${p.threads[0]!.id}`, p),
  ]) {
    for (const body of [
      forgeCommentFooter,
      "\n ",
      "a\0",
      "a\ud800",
      "a\u0085",
      "🌊".repeat(65504),
    ]) {
      edit.draft.body = body;
      expect(ready(edit)).toBeUndefined();
    }
    edit.draft.body = "🌊".repeat(65503);
    expect(ready(edit)).toBeTruthy();
  }
});
test("a destination mismatch is blocked even when the server calls it a conflict", () => {
  expect(
    classifyFailure({
      code: "forge_conflict",
      message: "The repository or sign-in changed. Load it again, then make your change.",
    }),
  ).toMatchObject({ blocked: true, conflict: false });
});
