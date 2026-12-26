import { forgeCommentFooter, methodExamples, methods } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import {
  submission,
  retireSubmission,
  pullTerms,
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
const comment = { ...anchor, commit, base: p.base, body: "keep" };
test("the fiftieth pending line fits and a different head, a retired review or a fifty-first never does", () => {
  const review = newPullEdit("review", p);
  review.draft.body = "review";
  review.draft.comments = Array.from({ length: 49 }, () => comment);
  expect(canStage(review, p)).toBe(true);
  expect(canStage(review, { ...p, headCommit: "other" })).toBe(false);
  expect(canStage({ ...review, retired: new Set([submission(review)]) }, p)).toBe(false);
  review.draft.comments.push(comment);
  expect(ready(review)).toBeTruthy();
  expect(canStage(review, p)).toBe(false);
  review.draft.comments.push(comment);
  expect(ready(review)).toBeUndefined();
});
test("retargeting requires a fresh selection for staged and direct comments", () => {
  const next = { ...p, base: "release" };
  const review = newPullEdit("review", p);
  review.draft.body = "summary";
  const deleted = { ...comment, side: "old" as const };
  review.draft.comments = [deleted];
  const updated = latest(review, next);
  expect(ready(updated, next)).toBeUndefined();
  updated.draft.comments = [{ ...deleted, base: next.base, line: 3 }];
  expect(ready(updated, next)).toBeTruthy();
  const line = newPullEdit("lineComment", p, undefined, anchor);
  line.draft.body = "line";
  expect(ready(line, next)).toBeUndefined();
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
      ...(form === "merge" && { expectedBase: p.base }),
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
  ).toMatchObject({ blocked: true, conflict: true });
});

test.each([
  "updatedAt",
  "title",
  "body",
  "headCommit",
  "base",
  "state",
  "mergeable",
  "autoMerge",
  "mergeMethods",
  "viewer",
  "locked",
  "cut",
  "headline",
  "thread",
  "canReply",
  "canResolve",
  "resolved",
] as const)("preflight detects a change to %s alone", (key) => {
  const before = structuredClone(p);
  before.commits = [{ ...p.commits[0]!, id: commit, headline: "original" }];
  const next = structuredClone(before);
  switch (key) {
    case "updatedAt":
      next.updatedAt++;
      break;
    case "title":
    case "body":
    case "base":
      next[key] += "!";
      break;
    case "headCommit":
      next.headCommit = "b".repeat(64);
      break;
    case "state":
      Object.assign(next, { state: "closed" });
      break;
    case "mergeable":
      Object.assign(next, { mergeable: "blocked" });
      break;
    case "autoMerge":
    case "locked":
    case "cut":
      next[key] = !next[key];
      break;
    case "mergeMethods":
      next.mergeMethods = [];
      break;
    case "viewer":
      next.viewer.canMerge = false;
      break;
    case "headline":
      next.commits[0]!.headline = "changed";
      break;
    case "thread":
      next.threads[0]!.id = "new";
      break;
    default:
      next.threads[0]![key] = !next.threads[0]![key];
  }
  expect(pullTerms(next)).not.toEqual(pullTerms(before));
});
test("editing checks trimmed changes and protects a cut description even if the timestamp is unchanged", () => {
  const edit = newPullEdit("editPullRequest", p);
  edit.draft.title = " " + p.title + " ";
  expect(ready(edit)).toBeUndefined();
  edit.draft.body = "different";
  expect(ready(edit)?.params).not.toHaveProperty("title");
  const cut = { ...p, cut: true };
  expect(compare(edit, cut)).toBe(true);
  const next = latest(edit, cut);
  expect(ready(next, cut)).toBeUndefined();
  next.draft.body = cut.body;
  next.draft.title = "keep";
  expect(ready(next, cut)).toBeUndefined();
  const clean = newPullEdit("editPullRequest", cut);
  clean.draft.title = " title ";
  expect(ready(clean, cut)?.params).toEqual({
    ...destination,
    expectedUpdatedAt: cut.updatedAt,
    title: "title",
  });
  clean.draft.body = "replace";
  expect(ready(clean, cut)).toBeUndefined();
});
test.each(["merge", "setAutoMerge"] as const)(
  "%s needs a selected offered method on an open pull",
  (form) => {
    expect(ready(newPullEdit(form, p))).toBeUndefined();
    const edit = newPullEdit(form, p, "merge");
    expect(pullRequestFor(edit, { ...p, state: "closed" }, destination, "project")).toBeUndefined();
    expect(compare(edit, { ...p, mergeMethods: ["rebase"] })).toBe(true);
    expect(compare(edit, { ...p, base: "another" })).toBe(true);
    expect(compare({ ...edit, conflict: true }, p)).toBe(true);
    expect(ready(edit)).toBeTruthy();
  },
);
test.each(["The change may have happened.", "The pull request may have merged."])(
  "an ambiguous outcome prevents conflict retries for %s",
  (message) => {
    expect(classifyFailure({ message, code: "forge_conflict" })).toMatchObject({
      uncertain: true,
      blocked: true,
      conflict: false,
    });
    expect(
      classifyFailure({ message: "Posted the line comment. " + message, code: "uncertain" }),
    ).toMatchObject({ uncertain: false, confirmed: true });
  },
);
test.each(["merge", "editPullRequest", "lineComment", "reply:t", "pullComment"] as const)(
  "a retired %s draft stays retired by value only",
  (form) => {
    const edit = newPullEdit(form, p, "merge", form === "lineComment" ? anchor : undefined);
    edit.draft.body = "first";
    const current = { ...p, threads: [{ ...p.threads[0]!, id: "t", canReply: true }] };
    expect(ready(edit, current)).toBeTruthy();
    retireSubmission(edit, edit, true);
    expect(ready(edit, current)).toBeUndefined();
    edit.draft.body = "other";
    expect(ready(edit, current)).toBeTruthy();
    edit.draft.body = "first";
    expect(ready(edit, current)).toBeUndefined();
  },
);
