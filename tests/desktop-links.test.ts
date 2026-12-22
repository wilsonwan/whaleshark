import { expect, test } from "vite-plus/test";
import { none, open, prepare, pull, pulls } from "../apps/server/src/pull-request-test-support";
import {
  connect,
  root,
  socketPath,
  start,
  startSession,
  useSessionServers,
} from "../apps/server/src/test-session-server";
import { createGitServerSource } from "../apps/web/src/git/server-source";
import { connectDesktop, live, until } from "./desktop-support";

useSessionServers();

test("the app links, lists and unlinks several pull requests through the desktop, and offers to publish the next one", async () => {
  const { env, gh, answers, run } = prepare();
  const upper = {
    ...pull,
    number: 43,
    head: { ...pull.head, ref: "upper" },
    base: { ref: "topic" },
  };
  gh.answer(none, {
    ...answers,
    [open()]: { json: [pull] },
    [pulls + "/43"]: { json: upper },
  });
  await start("sessions", { ...env, TMPDIR: root, WHALESHARK_TERMINAL_HOST: "detached" });
  const session = await startSession(await connect());
  const desktop = connectDesktop(socketPath);
  const git = createGitServerSource(desktop.server);
  const { source } = desktop;
  try {
    await live(desktop);
    const links = () => source.getState()?.sessions.find((row) => row.id === session)?.links;
    expect(links()).toEqual({ pulls: 0, issues: 0, state: null });
    expect(await source.links("links.refresh", { session, force: true })).toMatchObject({
      ok: true,
      value: { pulls: [{ number: 42, main: true }], problems: [] },
    });
    const url = "https://github.com/acme/widget/pull/43";
    const added = await source.links("links.add", { session, url });
    if (!added.ok) throw Error(added.failure.message);
    expect(added.value.links.pulls.map(({ number, stack }) => [number, stack?.position])).toEqual([
      [42, 1],
      [43, 2],
    ]);
    await until(() => links()?.pulls === 2, "both pull requests in the directory");
    const { repository } = added.value.added;
    expect(await source.links("links.get", { session, repository, number: 43 })).toMatchObject({
      ok: true,
      value: { pullRequest: { number: 43, base: "topic" } },
    });
    run("switch", "-c", "next");
    expect(await git.getPullRequest(session)).toMatchObject({
      ok: true,
      value: { several: true, branch: "next", pullRequest: { number: 43 } },
    });
    const removed = await source.links("links.remove", {
      session,
      kind: "pullRequest",
      repository,
      number: 43,
    });
    expect(removed).toMatchObject({ ok: true, value: { links: { pulls: [{ number: 42 }] } } });
    await until(() => links()?.pulls === 1, "one pull request in the directory");
  } finally {
    git.close();
    desktop.close();
  }
});
