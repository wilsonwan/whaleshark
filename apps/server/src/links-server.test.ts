import { expect, test, vi } from "vite-plus/test";
import { none, open, prepare, pull, pulls } from "./pull-request-test-support.ts";
import {
  connect,
  entityData,
  start,
  startSession,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

test("three pull requests, two of them stacked, and the starting issue are all listed in order after a restart", async () => {
  const { gh, env, answers } = prepare();
  const layer = (number: number, head: string, base: string, fields: object = {}) => ({
    ...pull,
    number,
    head: { ...pull.head, ref: head },
    base: { ref: base },
    ...fields,
  });
  const lower = layer(1, "topic", "main");
  const upper = layer(2, "upper", "topic", { graph: { reviewDecision: "CHANGES_REQUESTED" } });
  const apart = layer(3, "apart", "main");
  gh.answer(none, {
    ...answers,
    [open()]: { json: [lower] },
    ...Object.fromEntries(
      [lower, upper, apart].map((item) => [`${pulls}/${item.number}`, { json: item }]),
    ),
    "repos/acme/widget/issues/7": {
      json: { number: 7, title: "Login expires", html_url: null, state: "open" },
    },
  });
  const server = await start("sessions", env);
  const peer = await connect();
  const first = await startSession(peer);
  const { project } = (await entityData(peer, "session", first)) as { project: string };
  const started = await peer.client.call("sessions.start", {
    project,
    agent: "fake",
    from: { kind: "issue", number: 7 },
  });
  const session = started.session.id;
  await peer.client.call("links.refresh", { session, force: true });
  for (const number of [3, 2]) await peer.client.call("links.add", { session, number });
  const before = await peer.client.call("links.list", { session });
  expect(before.pulls.map(({ number, main, urgency }) => [number, main, urgency])).toEqual([
    [1, true, "open"],
    [2, false, "attention"],
    [3, false, "open"],
  ]);
  expect(before.stacks).toMatchObject([{ base: "main", size: 2, pulls: [1, 2] }]);
  expect(before.issues).toMatchObject([{ number: 7, linkedBy: "started" }]);
  await stop(server);
  await start("sessions", env);
  const again = await connect();
  expect(await again.client.call("links.list", { session })).toEqual(before);
  expect(await entityData(again, "session", session)).toMatchObject({
    links: { pulls: 3, issues: 1, state: "attention" },
    search: {
      links: expect.arrayContaining([
        { number: 7, title: "Login expires" },
        ...before.pulls.map(({ number, title }) => ({ number, title })),
      ]),
    },
    pullRequest: { number: 1 },
  });
  expect((await again.client.call("pullRequests.get", { session })).pullRequest).toMatchObject({
    number: 1,
    linkedBy: "branch",
  });
  await again.client.call("sessions.archive", { session, archived: true });
  for (const query of ["#7", "expires", "3", upper.title]) {
    const page = await again.client.call("sessions.archived", { query });
    expect(page.sessions.map((row) => row.id)).toContain(session);
  }
});

test("a pull worktree links and compares against the repository it fetched from", async () => {
  const { env, run, gh, answers } = prepare();
  run("remote", "rename", "origin", "upstream");
  run("commit", "--allow-empty", "-m", "On the pull request");
  run("push", "upstream", "main:release", "topic");
  run("update-ref", "-d", "refs/remotes/upstream/release");
  run("update-ref", "-d", "refs/remotes/upstream/topic");
  const source = {
    owner: "acme",
    name: "widget",
    remote: "upstream",
    branch: "topic",
    base: "release",
  };
  run("remote", "add", "origin", "git@github.com:other/widget.git");
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  gh.answer(none, { ...answers, [pulls + "/42"]: { json: { ...pull, base: { ref: "release" } } } });
  await start("sessions", env);
  const peer = await connect();
  const first = await startSession(peer);
  const { project } = (await entityData(peer, "session", first)) as { project: string };
  const started = await peer.client.call("sessions.start", {
    project,
    agent: "fake",
    from: { kind: "pullRequest", number: 42, source },
    worktree: { branch: "review", base: { kind: "remote", remote: "upstream", branch: "topic" } },
  });
  const target = { session: started.session.id };
  await vi.waitFor(
    async () =>
      expect((await peer.client.call("links.list", target)).pulls).toMatchObject([
        { number: 42, linkedBy: "started" },
      ]),
    { timeout: 10000 },
  );
  expect((await peer.client.call("git.baseFiles", { target })).base).toBe("upstream/release");
  expect((await peer.client.call("git.commits", { target, offset: 0 })).commits).toHaveLength(1);
  run("remote", "add", "mirror", "https://github.com/acme/widget");
  expect((await peer.client.call("git.baseFiles", { target })).base).toBe("upstream/release");
  const override = await peer.client.call("sessions.start", {
    project,
    agent: "fake",
    from: { kind: "pullRequest", number: 42, source },
    worktree: {
      branch: "other",
      base: { kind: "remote", remote: "origin", branch: "main", fetch: false },
    },
  });
  await vi.waitFor(
    async () =>
      expect(
        (await peer.client.call("links.list", { session: override.session.id })).pulls,
      ).toMatchObject([{ number: 42, repository: { owner: "acme" } }]),
    { timeout: 15000 },
  );
  run("remote", "rename", "upstream", "team");
  expect((await peer.client.call("git.commits", { target, offset: 0 })).base).toBe("team/release");
});
