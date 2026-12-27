import { expect, test } from "vite-plus/test";
import { readingOf, sampleLink } from "./mock-pull-requests";
import { createRepository } from "./mock-repository";
import { offerPublish } from "./publish";

const head = "1".repeat(40);

function offered(fields: { branch?: string | null; several?: boolean; state?: "open" | "merged" }) {
  const { branch = "next", several, state = "open" } = fields;
  const pullRequest = { ...sampleLink(12, head), head: "topic", state };
  const reading = { ...readingOf(createRepository({ head })), suggestedBase: "main" };
  return offerPublish(
    {
      reading: { ...reading, branch, pullRequest, ...(several && { several }) },
      account: { state: "signed-in", login: "sample" },
      readError: null,
    },
    {},
  );
}

test("with one pull request for a session, Publish waits until that one is merged or closed", () => {
  expect(offered({})).toBe(false);
  expect(offered({ state: "merged" })).toBe(true);
});

test("with several, another branch can be published while one is open, but not its base or its own branch", () => {
  expect(offered({ several: true })).toBe(true);
  expect(offered({ several: true, branch: "topic" })).toBe(false);
  expect(offered({ several: true, branch: "main" })).toBe(false);
  expect(offered({ several: true, branch: null })).toBe(false);
});
