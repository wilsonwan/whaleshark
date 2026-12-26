import { expect, test } from "vite-plus/test";
import {
  gitHubRepositoryMethods,
  repositoryAddress,
  sameRepository,
} from "./github-repositories.ts";

const widget = {
  url: "https://github.com/acme/widget.git",
  label: "acme/widget",
  folder: "widget",
  gitHub: { owner: "acme", name: "widget" },
};

test.each([
  " acme/widget.git ",
  "http://www.github.com/acme/widget/",
  "github.com/acme/widget?tab=readme-ov-file#install",
  "https://github.com/acme/widget/pull/12/files#diff-1",
  "https://GitHub.com/acme/widget/tree/feature/x",
])("%s names a repository on GitHub", (text) => {
  expect(repositoryAddress(text)).toEqual(widget);
});

test.each(["git@github.com:acme/widget.git", "ssh://git@github.com/acme/widget.git"])(
  "%s keeps the way the person chose to reach GitHub",
  (url) => {
    expect(repositoryAddress(url)).toEqual({ ...widget, url });
  },
);

test("other Git addresses keep working, also one without its scheme", () => {
  expect(repositoryAddress("git@example.org:team/api.git")).toEqual({
    url: "git@example.org:team/api.git",
    label: "git@example.org:team/api.git",
    folder: "api",
    gitHub: null,
  });
  expect(repositoryAddress("gitlab.com/team/sub/api")).toMatchObject({
    url: "https://gitlab.com/team/sub/api",
    folder: "api",
  });
});

test("words to search for are no address, and a wrong address says why", () => {
  for (const text of ["", "  ", "widget", "tide tables", "acme/", "a/b/c", "über/uns"])
    expect(repositoryAddress(text), text).toBeNull();
  for (const [text, rule] of [
    ["https://github.com/", "does not name"],
    ["https://github.com/settings/tokens", "does not name"],
    ["github.com/acme", "does not name"],
    ["http://example.org/x", "protect"],
    ["https://person:secret@example.org/x", "credentials"],
    ["/home/ada/code", "local path"],
    ["~/code", "local path"],
  ] as const)
    expect(repositoryAddress(text), text).toEqual({ error: expect.stringContaining(rule) });
});

test("GitHub tells no upper from lower case", () => {
  expect(sameRepository({ owner: "Acme", name: "Widget" }, { owner: "acme", name: "widget" })).toBe(
    true,
  );
  expect(sameRepository({ owner: "acme", name: "a" }, { owner: "acme", name: "b" })).toBe(false);
});

test("creating a repository requires an explicit visibility and valid GitHub names", () => {
  const schema = gitHubRepositoryMethods["git.putOnGitHub"].params;
  const input = { target: { session: "s1" }, owner: "team", name: "garden" };
  expect(schema.safeParse(input).success).toBe(false);
  for (const change of [
    { owner: "../team" },
    { name: ".." },
    { name: "team/garden" },
    { name: "a".repeat(101) },
  ]) {
    expect(schema.safeParse({ ...input, private: true, ...change }).success).toBe(false);
  }
});
