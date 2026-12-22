import { expect, test } from "vite-plus/test";
import { pullRequestLook } from "../sessions/pull-request-look";
import { sampleLinks } from "../sessions/sample-links";
import { linkColors } from "../ui/github";
import { attentionColor, linkInput, linkKey, pullFacts, type LinkCounts } from "./words";

const pullRequest = { number: 9, state: "open", checks: "passed", failed: 0, pending: 0 } as const;
const look = (links?: Partial<LinkCounts>) =>
  pullRequestLook({
    pullRequest,
    links: links && { pulls: 1, issues: 0, state: "open", ...links },
  })!;

test("one pull request looks the same with and without the server's links, but for what needs a person", () => {
  expect(look({})).toEqual(look());
  expect(look()).toMatchObject({ text: "#9", color: linkColors.open });
  expect(look({ state: "attention" })).toMatchObject({
    text: "#9",
    color: attentionColor,
    description: "pull request 9, open, checks passed, needs attention",
  });
  expect(look({ state: "failed" })).toMatchObject({
    color: linkColors.closed,
    description: "pull request 9, open, checks passed, failed checks or conflicts",
  });
});

test("several show their count in the colour of the state, and an unknown state only the count", () => {
  const shown = (state: string | null) => {
    const { text, color, description } = look({ pulls: 3, state });
    return [text, color, description];
  };
  expect(shown("failed")).toEqual([
    "3",
    linkColors.closed,
    "3 pull requests, failed checks or conflicts",
  ]);
  expect(shown("attention")).toEqual(["3", attentionColor, "3 pull requests, needs attention"]);
  expect(shown("running")).toEqual(["3", linkColors.open, "3 pull requests, checks running"]);
  expect(shown("open")).toEqual(["3", linkColors.open, "3 pull requests, open"]);
  expect(shown("done")).toEqual(["3", linkColors.merged, "3 pull requests, merged or closed"]);
  expect(shown("constructor")).toEqual(["3", linkColors.draft, "3 pull requests"]);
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

test("the owner and name of a repository match in any case, and an issue is not a pull request", () => {
  const [pull] = sampleLinks(0).pulls;
  const repository = { ...pull!.repository, owner: "SAMPLE" };
  expect(linkKey("pullRequest", { ...pull!, repository })).toBe(linkKey("pullRequest", pull!));
  expect(linkKey("issue", pull!)).not.toBe(linkKey("pullRequest", pull!));
});
