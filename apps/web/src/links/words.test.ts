import { expect, test } from "vite-plus/test";
import { linkedPullColor, pullRequestLook } from "../sessions";
import { sampleLinks } from "../sessions/sample-links";
import { linkColors } from "../ui/github";
import { attentionColor, linkInput, linkKey, pullFacts, pullState, type LinkCounts } from "./words";

const pullRequest = { number: 9, state: "open", checks: "passed", failed: 0, pending: 0 } as const;
const look = (links?: Partial<LinkCounts>) =>
  pullRequestLook({
    pullRequest,
    links: links && { pulls: 1, issues: 0, state: "open", ...links },
  })!;

test("one pull request looks the same with and without the server's links, but for what needs a person", () => {
  expect(look({})).toEqual(look());
  expect(look()).toMatchObject({ text: "#9", color: linkColors.draft });
  expect(look({ state: "attention" })).toMatchObject({
    text: "#9",
    color: attentionColor,
    description: "pull request 9, open, checks passed, needs attention",
  });
  expect(look({ state: "attention", ready: true })).toMatchObject({
    color: linkColors.open,
    description: "pull request 9, open, checks passed, ready to merge",
  });
  expect(look({ state: "failed" })).toMatchObject({
    color: linkColors.closed,
    description: "pull request 9, open, checks passed, failed checks or conflicts",
  });
});

test("several show their count in the colour of the state, and an unknown state only the count", () => {
  const shown = (state: string | null, ready?: true) => {
    const { text, color, description } = look({ pulls: 3, state, ready });
    return [text, color, description];
  };
  expect(shown("failed")).toEqual([
    "3",
    linkColors.closed,
    "3 pull requests, failed checks or conflicts",
  ]);
  expect(shown("attention")).toEqual(["3", attentionColor, "3 pull requests, needs attention"]);
  expect(shown("attention", true)).toEqual([
    "3",
    linkColors.open,
    "3 pull requests, ready to merge",
  ]);
  expect(shown("running")).toEqual(["3", linkColors.draft, "3 pull requests, checks running"]);
  expect(shown("open")).toEqual(["3", linkColors.draft, "3 pull requests, open"]);
  expect(shown("done")).toEqual(["3", linkColors.merged, "3 pull requests, merged or closed"]);
  expect(shown("constructor")).toEqual(["3", linkColors.draft, "3 pull requests"]);
});

test("a linked session with only held checks needs attention", () => {
  const look = pullRequestLook({
    pullRequest: { ...pullRequest, checks: "failed", failed: 1, held: 1 },
    links: { pulls: 1, issues: 0, state: "attention" },
  });
  expect(look?.description).toContain("Waits for your yes");
  expect(look?.color).toBe(attentionColor);
});
test("held checks need attention and do not inflate failures", () => {
  const [pull] = sampleLinks(0).pulls;
  const checks = {
    summary: "failed" as const,
    held: 1,
    counts: { failed: 1, pending: 0, passed: 0, skipped: 0 },
  };
  const row = { ...pull!, state: "open" as const, checks };
  const held = { text: "Waits for your yes", tone: "attention" };
  expect(pullState(row)).toEqual(held);
  expect(pullFacts(row)).toContainEqual(held);
  checks.counts.failed++;
  expect(pullFacts(row)).toContainEqual({ text: "1 check failed", tone: "failed" });
});
test("issues alone have no icon", () => {
  const links = { pulls: 0, issues: 2, state: null };
  expect(pullRequestLook({ pullRequest: null, links })).toBeNull();
});

test("a number, a number sign and an address without a scheme are read", () => {
  expect(linkInput(" #12 ")).toEqual({ number: 12 });
  expect(linkInput("12")).toEqual({ number: 12 });
  expect(linkInput("github.com/a/b/pull/1")).toEqual({ url: "https://github.com/a/b/pull/1" });
  expect(linkInput("https://github.com/a/b/pull/1")).toEqual({
    url: "https://github.com/a/b/pull/1",
  });
  for (const wrong of ["", "  ", "0", "#99999999999"]) expect(linkInput(wrong)).toBeNull();
});

test("a pull request says what stands in its way first, and a merged one only that", () => {
  const [pull] = sampleLinks(0).pulls;
  const words = (fields: object) =>
    pullFacts({ ...pull!, watch: null, ...fields }).map((f) => f.text);
  expect(
    words({ state: "draft", conflict: true, review: "changes-requested", reviewRequested: true }),
  ).toEqual([
    "Draft",
    "Conflicts",
    "Changes asked for",
    "Waits for your review",
    "1 check running",
  ]);
  expect(words({ state: "merged", conflict: true })).toEqual(["Merged"]);
  expect(words({ checks: { ...pull!.checks, summary: "none" }, review: "from-later" })).toEqual([]);
});

test("a pull request's state in a few words is what matters most about it", () => {
  const [pull] = sampleLinks(0).pulls;
  const passed = { ...pull!.checks, summary: "passed" as const };
  const words = (fields: object) =>
    pullState({ ...pull!, checks: passed, review: null, ...fields }).text;
  expect(words({ state: "merged", conflict: true })).toBe("Merged");
  expect(words({ checks: { ...passed, summary: "failed" }, conflict: true })).toBe("Checks failed");
  expect(words({ conflict: true, ready: true })).toBe("Conflicts");
  expect(words({ ready: true, reviewRequested: true })).toBe("Waits for your review");
  expect(words({ ready: true })).toBe("Ready to merge");
  expect(words({ state: "draft" })).toBe("Draft");
  expect(words({})).toBe("Open");
});

test("a linked pull request is green only when it is ready to merge", () => {
  const [pull] = sampleLinks(0).pulls;
  const color = (fields: object) =>
    linkedPullColor({
      ...pull!,
      state: "open",
      urgency: "open",
      review: null,
      reviewRequested: false,
      ready: false,
      ...fields,
    });
  expect(color({})).toBe(linkColors.draft);
  expect(color({ urgency: "attention", ready: true })).toBe(linkColors.open);
  expect(color({ urgency: "attention", ready: true, reviewRequested: true })).toBe(attentionColor);
  expect(color({ urgency: "attention", review: "changes-requested" })).toBe(attentionColor);
  expect(color({ urgency: "failed" })).toBe(linkColors.closed);
  expect(color({ state: "merged", urgency: "done" })).toBe(linkColors.merged);
});

test("the owner and name of a repository match in any case, and an issue is not a pull request", () => {
  const [pull] = sampleLinks(0).pulls;
  const repository = { ...pull!.repository, owner: "SAMPLE" };
  expect(linkKey("pullRequest", { ...pull!, repository })).toBe(linkKey("pullRequest", pull!));
  expect(linkKey("issue", pull!)).not.toBe(linkKey("pullRequest", pull!));
});
