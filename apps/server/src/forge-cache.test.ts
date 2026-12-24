import { expect, test, vi } from "vite-plus/test";
import { ForgeCache, ForgeCursors } from "./forge-cache.ts";
import { repository, standIn } from "./forge-test-support.ts";
import { none, input, pull, pulls } from "./pull-request-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";
import { TestClock } from "./test-sessions.ts";

useSessionServers();
const other = { ...repository, name: "another" };
const login = "river";

test.each([
  ["forge.issues", 30000],
  ["forge.runs", 30000],
  ["forge.runBranch", 30000],
  ["forge.run", 15000],
  ["forge.pullRequests", 30000],
  ["forge.issue", 15000],
  ["forge.pullRequest", 15000],
  ["forge.comments", 15000],
  ["forge.comment", 15000],
  ["forge.changedFiles", 15000],
  ["forge.fileDiff", 15000],
  ["forge.startText", 15000],
  ["forge.choices", 300000],
] as const)("%s expires from completion and shares refreshes", async (method, ttl) => {
  const clock = new TestClock();
  const cache = new ForgeCache(clock);
  cache.signedInAs(login);
  let calls = 0;
  const read = (refresh = false, repo = repository) =>
    cache.read(repo, login, [method], refresh, async () => ++calls);
  const first = read();
  clock.advance(1000);
  expect(await Promise.all([first, read()])).toEqual([1, 1]);
  clock.advance(ttl - 1);
  expect(await read()).toBe(1);
  expect(await read(false, other)).toBe(2);
  clock.advance(1);
  expect(await read()).toBe(3);
  expect(await Promise.all([read(true), read(true), read()])).toEqual([4, 4, 4]);
  cache.invalidate(repository);
  expect(await read(false, other)).toBe(2);
  expect(await read()).toBe(5);
});

test("a kept page is read again after the clock was put back", async () => {
  const clock = new TestClock();
  const cache = new ForgeCache(clock);
  cache.signedInAs(login);
  let calls = 0;
  const read = () => cache.read(repository, login, ["forge.issues"], false, async () => ++calls);
  expect(await read()).toBe(1);
  clock.jump(-1);
  expect(await read()).toBe(2);
});

test.each([
  { limit: 200, length: 1 },
  { limit: 32, length: 1024 * 1024 - 200 },
])(
  "least recently used results are dropped at $limit entries of $length bytes",
  async ({ limit, length }) => {
    const cache = new ForgeCache(new TestClock());
    cache.signedInAs(login);
    const load = vi.fn(async () => "x".repeat(length));
    const read = (n: number) => cache.read(repository, login, ["forge.issue", n], false, load);
    for (let i = 0; i < limit; i++) await read(i);
    await read(0);
    expect(load).toHaveBeenCalledTimes(limit);
    await read(limit);
    await read(0);
    expect(load).toHaveBeenCalledTimes(limit + 1);
    await read(1);
    expect(load).toHaveBeenCalledTimes(limit + 2);
  },
);

test("a read with the previous login never starts", async () => {
  const cache = new ForgeCache(new TestClock());
  cache.signedInAs("bay");
  const load = vi.fn(async () => "old");
  expect(await cache.read(repository, login, ["forge.issues"], false, load)).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
});

test.each(["switch", "sign-out", "create", "authentication failure"])(
  "%s clears completed and pending results, even when the account returns",
  async (reason) => {
    const gh = standIn(root);
    gh.answer({ json: { login } });
    const account = () => gh.forge.account(gh.request(), true);
    await account();
    const cache = gh.forge.cache;
    let finish!: (value: string) => void;
    const late = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const read = (n: number, value: string | Promise<string>, repo = repository) =>
      cache.read(repo, login, ["forge.issue", n], false, async () => value);
    await read(1, "old");
    await read(1, "other", other);
    const pending = Promise.all([read(2, late), read(2, late)]);
    if (reason === "create") {
      gh.answer(none, { [pulls]: { json: pull } });
      await gh.forge.createPullRequest(
        repository,
        { ...input, head: "topic", base: "main" },
        gh.request(),
      );
    } else if (reason === "authentication failure") {
      gh.answer({ status: 401, code: 1 });
      await expect(gh.forge.defaultBranch(repository, gh.request())).rejects.toMatchObject({
        code: "forge_signed_out",
      });
    } else {
      gh.answer(reason === "switch" ? { json: { login: "bay" } } : { code: 4 });
      await account();
    }
    gh.answer({ json: { login } });
    await account();
    expect(await read(1, "new")).toBe("new");
    expect(await read(1, "new", other)).toBe(reason === "create" ? "other" : "new");
    expect(await read(2, "new")).toBe("new");
    finish("late");
    expect(await pending).toEqual([undefined, undefined]);
    expect(await read(2, "again")).toBe("new");
  },
);

test("cursors reject tampering, a different binding and a new server secret", () => {
  const cursors = new ForgeCursors();
  const cursor = cursors.issue("one", "opaque=+/-", 999)!;
  expect(cursors.open("one", cursor)).toEqual({ after: "opaque=+/-", position: 999 });
  for (const open of [
    () => cursors.open("two", cursor),
    () => cursors.open("one", "!" + cursor.slice(1)),
    () => cursors.open("one", cursor + "x"),
    () => new ForgeCursors().open("one", cursor),
  ])
    expect(open).toThrow("This list changed. Load it again from the start.");
  expect(cursors.issue("one", "x".repeat(345))).toHaveLength(512);
  expect(() => cursors.issue("one", "x".repeat(346))).toThrow("too long");
});
