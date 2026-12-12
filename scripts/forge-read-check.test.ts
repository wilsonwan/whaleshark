import { expect, test, vi } from "vite-plus/test";
import { standIn } from "../apps/server/src/forge-test-support.ts";
import {
  account,
  answer,
  choices,
  comment,
  detail,
  issue,
  note,
  pull,
  search,
  threads,
} from "../apps/server/src/forge-read-test-support.ts";
import { none } from "../apps/server/src/pull-request-test-support.ts";
import { root, useSessionServers } from "../apps/server/src/test-session-server.ts";
import { checkForgeReads } from "./forge-read-check.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const args = ["acme/widget", "42", "42", note.id];

test("the manual check prints only outcomes and counts and makes no writes", async () => {
  const gh = standIn(root);
  gh.clock.time = Date.now();
  gh.answer(none, {
    user: account,
    Search: [search([issue]), search([pull])],
    Issue: detail(issue),
    Pull: detail(pull),
    Threads: threads(),
    Comments: detail(issue),
    Comment: answer({ node: comment }),
    Bodies: answer({ nodes: [comment] }),
    Choices: choices,
  });
  const lines: string[] = [];
  expect(await checkForgeReads(gh.forge, args, (line) => lines.push(line))).toBe(true);
  expect(lines).toEqual([
    "issues ok 1",
    "issue ok 300",
    "pullRequests ok 1",
    "pullRequest ok 1",
    "comments ok 1",
    "comment ok 10",
    "choices ok 3",
  ]);
  for (const { input, args } of gh.api())
    if (input) {
      expect(args[1]).toBe("graphql");
      expect(JSON.parse(input).query).toMatch(/^query /);
    }
});

test("the manual check needs an explicit repository and ids and stops at a limit", async () => {
  const gh = standIn(root);
  gh.clock.time = Date.now();
  const lines: string[] = [];
  const check = (args: string[]) => checkForgeReads(gh.forge, args, (line) => lines.push(line));
  for (const invalid of [
    [],
    ["--other", ...args.slice(1)],
    [args[0]!, "0", "1", "x"],
    [...args.slice(0, 3), "x/"],
  ])
    expect(await check(invalid)).toBe(false);
  expect(gh.calls()).toHaveLength(0);
  gh.answer({ status: 403, headers: { "x-ratelimit-remaining": "0" } }, { user: account });
  expect(await check(args)).toBe(false);
  expect(lines.at(-1)).toBe("issues forge_rate_limited");
  expect(gh.api()).toHaveLength(2);
});
