import { expect, test } from "vite-plus/test";
import { GivenSecrets } from "./given-secrets.ts";
import type { NewPullLink } from "./link-store.ts";
import { cleanIssue, cleanPull } from "./link-text.ts";

const value = "sample-value-91";
const repository = { host: "github.com", owner: "acme", name: "widget" };
const link: NewPullLink = {
  forge: "github",
  repository,
  linkedAt: 1,
  pullRequest: {
    number: 42,
    state: "open",
    url: "https://github.com/acme/widget/pull/42",
    title: "Use " + value,
    head: "topic",
    base: "main",
    headCommit: "a".repeat(40),
    checks: {
      summary: "passed",
      counts: { passed: 1, failed: 0, pending: 0, skipped: 0 },
      items: [
        {
          name: "build " + value,
          state: "passed",
          url: "https://example.com/" + value,
          run: "97",
          job: "23",
        },
      ],
      truncated: false,
    },
    linkedBy: "tool",
    checkedAt: 2,
  },
};
const issue = {
  forge: "github",
  repository,
  number: 7,
  linkedBy: "tool",
  linkedAt: 1,
  checkedAt: 2,
};

function given() {
  const secrets = new GivenSecrets();
  secrets.add(1, value);
  return secrets;
}

test("the texts and addresses of a link are cleaned, and cleaning again changes nothing", () => {
  const secrets = given();
  const clean = cleanPull(link, secrets);
  expect(clean).toEqual({
    ...link,
    pullRequest: {
      ...link.pullRequest,
      title: "Use [secret]",
      checks: {
        ...link.pullRequest.checks,
        items: [{ name: "build [secret]", state: "passed", url: null, run: "97", job: "23" }],
      },
    },
  });
  expect(cleanPull(clean, secrets)).toEqual(clean);
  expect(
    cleanIssue(
      { ...issue, state: "open", title: value, url: "https://example.com/" + value },
      secrets,
    ),
  ).toMatchObject({ title: "[secret]", url: null });
});

test("a title cut at its limit drops the start of a value, and a mark never makes it too long", () => {
  const titled = (title: string) =>
    cleanIssue({ ...issue, state: "open", url: null, title }, given()).title;
  expect(titled("x".repeat(290) + value.slice(0, 10))).toBe("x".repeat(290));
  const short = new GivenSecrets();
  short.add(1, "ab");
  const { title } = cleanIssue(
    { ...issue, state: "open", url: null, title: "ab" + "x".repeat(298) },
    short,
  );
  expect(title).toBe("[secret]" + "x".repeat(292));
});

test("a session without a secret keeps its links as they are", () => {
  expect(cleanPull(link, new GivenSecrets())).toBe(link);
});
