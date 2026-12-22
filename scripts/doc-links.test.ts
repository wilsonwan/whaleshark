import { expect, test } from "vite-plus/test";
import { anchors, brokenLinks, brokenRepositoryLinks } from "./doc-links.ts";

test("links between the pages and from the apps to the guide lead somewhere", () => {
  expect(brokenRepositoryLinks()).toEqual([]);
});

test("a missing page and a missing heading are named, from a page and from an app", () => {
  const pages = [
    {
      path: "docs/README.md",
      text: "# Guide\n[a](start.md) [b](start.md#two-words) [c](gone.md) [d](start.md#none) [e](#guide) [f](https://example.org/x.md)",
    },
    { path: "docs/start.md", text: "# Two words\n```sh\n# none\n```\n[up](../README.md)" },
  ];
  const apps = [
    {
      path: "Guide.kt",
      text: 'START("docs/start.md"), GONE("docs/old.md"), PART("docs/start.md#x")',
    },
  ];
  expect(brokenLinks(pages, apps, ["docs/README.md", "docs/start.md", "README.md"])).toEqual([
    "docs/README.md links to docs/gone.md, but docs/gone.md does not exist.",
    "docs/README.md links to docs/start.md#none, but docs/start.md has no such heading.",
    "Guide.kt links to docs/old.md, but docs/old.md does not exist.",
    "Guide.kt links to docs/start.md#x, but docs/start.md has no such heading.",
  ]);
});

test("anchors follow GitHub's rules for punctuation, code and repeated headings", () => {
  expect([...anchors("# What’s `new`?\n## A – b\n## A – b\n### [Link](x.md) here")]).toEqual([
    "whats-new",
    "a--b",
    "a--b-1",
    "link-here",
  ]);
});
