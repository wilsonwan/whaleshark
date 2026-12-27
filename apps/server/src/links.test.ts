import { mkdirSync } from "node:fs";
import type { ParsedParams } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { commitAll, write } from "./git-test-support.ts";
import type { Call } from "./methods.ts";
import {
  closed,
  input,
  none,
  open,
  prepare,
  pull,
  pulls,
  sha,
} from "./pull-request-test-support.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, useSessionServers } from "./test-session-server.ts";
import { testAdapter } from "./test-sessions.ts";
import type { ForgeTools } from "./tools/forge-tools.ts";
import { failedStatus, state as watchState } from "./watch-test-support.ts";
import { getWatch } from "./watch-state.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const repository = { forge: "github", host: "github.com", owner: "acme", name: "widget" };
const watched = { forge: "github" as const, owner: "acme", name: "widget" };
const issuePath = "repos/acme/widget/issues/";
const issue = {
  number: 7,
  title: "Login expires",
  html_url: "https://github.com/acme/widget/issues/7",
  state: "open",
};
const numbered = (number: number, head = "h" + number, fields: object = {}) => ({
  ...pull,
  number,
  head: { ...pull.head, ref: head },
  ...fields,
});
const answered = (...items: { number: number }[]) =>
  Object.fromEntries(items.map((item) => [`${pulls}/${item.number}`, { json: item }]));

async function setup() {
  mkdirSync(dataDir, { mode: 0o700 });
  const { gh, env, run, answers } = prepare();
  const db = memoryDatabase();
  const stops: (() => Promise<void>)[] = [];
  onTestFinished(async () => {
    for (const stop of stops) await stop();
  });
  let forge!: () => ForgeTools;
  const directory = new Directory();
  const agent = testAdapter();
  const handlers = setupHandlers({
    db,
    dataDir,
    home,
    directory,
    sessionClock: gh.clock,
    adapters: [agent.adapter],
    environment: async () => env,
    onStop: (stop) => stops.push(stop),
    onTools: (tools) => {
      forge = tools.forge!;
    },
    fail: (error) => {
      throw error;
    },
  });
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: folder }, call)).project.id;
  const start = async (extra: Partial<ParsedParams<"sessions.start">> = {}) =>
    (await handlers["sessions.start"]({ project, agent: "test", ...extra }, call)).session.id;
  const session = await start();
  const add = (number: number, id = session) =>
    handlers["links.add"]({ session: id, number }, call);
  const remove = (number: number, kind: "pullRequest" | "issue" = "pullRequest") =>
    handlers["links.remove"]({ session, kind, repository, number }, call);
  const list = async (id = session) => handlers["links.list"]({ session: id }, call);
  const refresh = (force = false, id = session) =>
    handlers["links.refresh"]({ session: id, force }, call);
  const watch = (number: number, on = true) =>
    handlers["pullRequests.watch"]({ session, repository: watched, number, on }, call);
  const items = async () => (await handlers["timeline.fetch"]({ session }, call)).items;
  const entity = (id = session) => directory.get("session", id)!.data;
  const script = { ...answers };
  delete (script as Record<string, unknown>)[pulls + "/42"];
  return {
    gh,
    run,
    answers: script,
    db,
    agent,
    handlers,
    call,
    project,
    start,
    session,
    add,
    remove,
    list,
    refresh,
    watch,
    items,
    entity,
    env,
    tools: () => forge(),
  };
}
const numbers = ({ pulls }: { pulls: { number: number }[] }) => pulls.map(({ number }) => number);

test("a person links by number or address and unlinks, and the directory follows", async () => {
  const { gh, answers, add, remove, list, entity, handlers, call, session } = await setup();
  gh.answer(none, {
    ...answers,
    ...answered(numbered(1, "a"), numbered(2, "b", { base: { ref: "a" } })),
    [issuePath + 7]: { json: issue },
    "repos/other/thing/pulls/5": { json: numbered(5) },
    "repos/Other/Thing/pulls/5": { json: numbered(5) },
  });
  expect(entity()).not.toHaveProperty("links");
  expect((await add(2)).added).toEqual({ kind: "pullRequest", repository, number: 2 });
  await add(1);
  expect((await add(7)).added).toEqual({ kind: "issue", repository, number: 7 });
  const url = "https://github.com/other/thing/pull/5";
  const { links } = await handlers["links.add"]({ session, url }, call);
  expect(numbers(links)).toEqual([5, 1, 2]);
  expect(links.stacks).toMatchObject([{ base: "main", size: 2, pulls: [1, 2] }]);
  expect(links.pulls[2]).toMatchObject({ stack: { position: 2, size: 2 }, linkedBy: "person" });
  expect(links.issues).toMatchObject([{ number: 7, title: "Login expires", state: "open" }]);
  expect(entity()).toMatchObject({
    links: { pulls: 3, issues: 1, state: "open" },
    pullRequest: { number: 5 },
  });
  await handlers["links.add"]({ session, url: url.replace("other/thing", "Other/Thing") }, call);
  expect((await list()).pulls).toHaveLength(3);
  await expect(add(99)).rejects.toMatchObject({ code: "not_found" });
  await expect(
    handlers["links.add"]({ session, url: "https://example.org/a/b/pull/1" }, call),
  ).rejects.toMatchObject({ code: "invalid_params" });
  for (const number of [1, 2]) await remove(number);
  await remove(7, "issue");
  await handlers["links.remove"](
    {
      session,
      kind: "pullRequest",
      repository: { ...repository, owner: "other", name: "thing" },
      number: 5,
    },
    call,
  );
  expect(await list()).toEqual({ pulls: [], issues: [], stacks: [] });
  expect(entity()).toMatchObject({ pullRequest: null });
  expect(entity()).not.toHaveProperty("links");
});

test("a refresh reads every open link at once, ended ones only when forced, and one failure stays its own", async () => {
  const { gh, answers, add, refresh, list, run } = await setup();
  run("switch", "main");
  const three = [numbered(1), numbered(2), numbered(3)];
  gh.answer(none, { ...answers, ...answered(...three), [issuePath + 7]: { json: issue } });
  for (const number of [1, 2, 3, 7]) await add(number);
  const title = { title: "Fresh" };
  gh.clock.advance(15_000);
  gh.answer(none, {
    ...answers,
    ...answered(numbered(1, "h1", title), numbered(3, "h3", { state: "closed" })),
    [issuePath + 7]: { json: { ...issue, ...title } },
  });
  let before = gh.items().length;
  const partial = await refresh();
  expect(gh.items()).toHaveLength(before + 1);
  expect(partial.problems).toMatchObject([{ kind: "pullRequest", number: 2, code: "not_found" }]);
  expect(partial.pulls.map(({ number, title }) => [number, title])).toEqual([
    [2, pull.title],
    [1, "Fresh"],
    [3, pull.title],
  ]);
  expect(partial.issues).toMatchObject([{ title: "Fresh" }]);
  gh.answer(none, {
    ...answers,
    ...answered(numbered(1), numbered(2), numbered(3, "h3", { ...title, state: "closed" })),
    [issuePath + 7]: { json: issue },
  });
  gh.clock.advance(15_000);
  before = gh.items().length;
  await refresh();
  expect((await list()).pulls.at(-1)).toMatchObject({ number: 3, title: pull.title });
  await refresh(true);
  expect((await list()).pulls.at(-1)).toMatchObject({ number: 3, title: "Fresh" });
  expect(gh.items()).toHaveLength(before + 2);
});

test("the open layers of a linked pull request's stack are linked too, but not one that was unlinked", async () => {
  const { gh, answers, add, remove, refresh, list } = await setup();
  const graph = {
    stack: {
      number: 9,
      size: 4,
      baseRefName: "main",
      entries: {
        nodes: [1, 2, 3, 4].map((number) => ({
          position: number,
          pullRequest: { number, state: number === 1 ? "MERGED" : "OPEN" },
        })),
      },
    },
  };
  const layers = [2, 3, 4].map((number) => numbered(number, "h" + number, { graph }));
  gh.answer(none, { ...answers, ...answered(...layers) });
  const { links } = await add(3);
  expect(numbers(links)).toEqual([2, 3, 4]);
  expect(links.pulls.map(({ linkedBy }) => linkedBy)).toEqual(["stack", "person", "stack"]);
  expect(links.stacks).toMatchObject([{ size: 4, pulls: [2, 3, 4] }]);
  expect(links.pulls[0]?.stack).toMatchObject({ position: 2, size: 4 });
  await remove(4);
  await refresh(true);
  expect(numbers(await list())).toEqual([2, 3]);
  await add(4);
  expect(numbers(await list())).toEqual([2, 3, 4]);
});

test("the branch's pull request stays unlinked after an unlink until someone names it", async () => {
  const { gh, answers, add, remove, refresh, list } = await setup();
  gh.answer(none, { ...answers, [open()]: { json: [pull] }, ...answered(pull) });
  expect(numbers(await refresh())).toEqual([42]);
  await remove(42);
  expect(numbers(await refresh(true))).toEqual([]);
  await add(42);
  expect((await list()).pulls).toMatchObject([{ number: 42, linkedBy: "person", main: true }]);
});

test("the issue or pull request a session is started from is linked, and stays unlinked after an unlink", async () => {
  const { gh, answers, start, list, handlers, call, refresh, entity } = await setup();
  gh.answer(none, {
    ...answers,
    ...answered(numbered(8)),
    [issuePath + 7]: { json: issue },
  });
  const from = await start({ from: { kind: "issue", number: 7 } });
  await vi.waitFor(async () => expect((await list(from)).issues).toHaveLength(1), {
    timeout: 10_000,
  });
  expect((await list(from)).issues).toMatchObject([{ number: 7, linkedBy: "started" }]);
  expect(entity(from)).toMatchObject({
    pullRequest: null,
    links: { pulls: 0, issues: 1, state: null },
  });
  await handlers["links.remove"]({ session: from, kind: "issue", repository, number: 7 }, call);
  await refresh(true, from);
  expect((await list(from)).issues).toEqual([]);
  const other = await start({ from: { kind: "pullRequest", number: 8 } });
  await vi.waitFor(async () => expect(numbers(await list(other))).toEqual([8]), {
    timeout: 10_000,
  });
});

test("two watches wake the same session about their own pull request, and an unlink ends only one", async () => {
  const {
    gh,
    answers,
    add,
    remove,
    watch,
    items,
    session,
    db,
    handlers,
    call,
    project,
    entity,
    agent,
  } = await setup();
  const two = [numbered(1, "topic"), numbered(2)];
  gh.answer(none, { ...answers, ...answered(...two) });
  for (const { number } of two) await add(number);
  await handlers["projects.setTrust"]({ project, trust: "trusted" }, call);
  await handlers["sessions.send"]({ session, text: "working" }, call);
  gh.answer(none, {
    ...answers,
    ...answered(...two),
    Watch: watchState([failedStatus], { number: 1 }),
  });
  await watch(1);
  gh.answer(none, {
    ...answers,
    ...answered(...two),
    Watch: watchState([failedStatus], { number: 2 }),
  });
  await watch(2);
  const links = new SessionStore(db).links;
  const watches = () => links.pulls(session).map(({ id }) => getWatch(db, id)?.wakes);
  await vi.waitFor(() => expect(watches()).toEqual([1, 1]), { timeout: 10_000 });
  const { entries } = await handlers["sessions.queue"]({ session }, call);
  expect(entries.map(({ text }) => text.split("\n")[0])).toEqual([
    "Pull request #1 in acme/widget needs attention (watching is on; wake 1 of 5).",
    "Pull request #2 in acme/widget needs attention (watching is on; wake 1 of 5).",
  ]);
  expect(entity()).toMatchObject({ links: { state: "failed" } });
  await remove(1);
  expect((await handlers["links.list"]({ session }, call)).pulls).toMatchObject([
    { number: 2, watch: { on: true, wakes: 1 } },
  ]);
  agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(
    async () =>
      expect(
        (await items()).filter((i) => i.kind === "user" && i.automatic === "watch"),
      ).toHaveLength(1),
    { timeout: 10_000 },
  );
});

test("the watch tool takes the only open pull request, and asks for a number when there are more", async () => {
  const { gh, answers, add, session, tools } = await setup();
  gh.answer(none, {
    ...answers,
    ...answered(numbered(1), numbered(2, "h2", { state: "closed" }), numbered(3)),
  });
  const target = (number?: number) => tools().watches!.target(session, number);
  expect(() => target()).toThrow(expect.objectContaining({ code: "not_found" }));
  await add(1);
  await add(2);
  expect(target()).toMatchObject({ number: 1 });
  await add(3);
  expect(() => target()).toThrow(
    "This session has several open pull requests: #1, #3. Give the number of one.",
  );
  expect(target(3)).toMatchObject({ number: 3 });
  expect(() => target(9)).toThrow(expect.objectContaining({ code: "not_found" }));
});

test("a branch started from a linked pull request's head is published on top of it", async () => {
  const { gh, answers, add, run, env, handlers, call, session } = await setup();
  write(folder, "a", "lower");
  commitAll(env, folder);
  run("push", "origin", "main", "topic");
  run("fetch", "origin");
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const lower = numbered(1, "topic");
  gh.answer(none, { ...answers, ...answered(lower) });
  await add(1);
  const suggested = async () =>
    (await handlers["pullRequests.get"]({ session }, call)).suggestedBase;
  run("switch", "-c", "plain", "main");
  write(folder, "b", "plain");
  commitAll(env, folder);
  expect(await suggested()).toBe("main");
  run("switch", "-c", "upper", "topic");
  expect(await suggested()).toBe("topic");
  write(folder, "b", "upper");
  commitAll(env, folder);
  expect(await suggested()).toBe("topic");
  const upper = numbered(2, "upper", { base: { ref: "topic" } });
  gh.answer(none, {
    ...answers,
    [open("upper") + "&base=topic"]: { json: [] },
    [closed("upper")]: { json: [] },
    [pulls]: { json: upper },
    ...answered(lower, upper),
  });
  await handlers["pullRequests.publish"]({ session, ...input }, call);
  const created = gh.api().find((c) => c.args[1] === pulls)!;
  expect(JSON.parse(created.input)).toMatchObject({ head: "upper", base: "topic" });
  const { stacks } = await handlers["links.list"]({ session }, call);
  expect(stacks).toMatchObject([{ base: "main", size: 2, pulls: [1, 2] }]);
  gh.answer(none, { ...answers, ...answered(numbered(1, "topic", { state: "closed" }), upper) });
  run("switch", "-c", "third", "topic");
  await handlers["links.refresh"]({ session, force: true }, call);
  expect(await suggested()).toBe("main");
});

test("a new pull request of a full session is made but not linked, and naming another says why", async () => {
  const { gh, answers, add, handlers, call, session, db } = await setup();
  const links = new SessionStore(db).links;
  gh.answer(none, { ...answers, ...answered(numbered(1), pull) });
  await add(1);
  const [first] = links.pulls(session);
  for (let number = 100; number < 149; number++)
    links.savePull(
      session,
      { ...first!, pullRequest: { ...first!.pullRequest, number, headCommit: sha } },
      "named",
    );
  await expect(add(42)).rejects.toMatchObject({ code: "limit_reached" });
  const published = await handlers["pullRequests.publish"]({ session, ...input }, call);
  expect(published).toMatchObject({ created: true, pullRequest: { number: 42 } });
  expect(links.pulls(session)).toHaveLength(50);
});
