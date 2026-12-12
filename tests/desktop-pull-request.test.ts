import { expect, test } from "vite-plus/test";
import { write } from "../apps/server/src/git-test-support";
import { none, prepare, pull, pulls, sha } from "../apps/server/src/pull-request-test-support";
import {
  connect,
  folder,
  root,
  socketPath,
  start,
  startSession,
  useSessionServers,
} from "../apps/server/src/test-session-server";
import { createGitServerSource } from "../apps/web/src/git/server-source";
import { connectDesktop, live, until } from "./desktop-support";

useSessionServers();

test("publish pushes the session's change and brings its checks into the desktop directory", async () => {
  const { env, run, remote, gh, answers } = prepare();
  const title = "Update the first example";
  const body = "Use the new wording.\n\nSee example a.\n";
  const message = "Revise example a";
  const created = { json: { ...pull, title, draft: true } };
  const runs = `repos/acme/widget/commits/${sha}/check-runs?per_page=100&page=1`;
  const checkUrl = "https://github.com/acme/widget/actions/runs/1";
  gh.answer(none, {
    ...answers,
    [pulls]: created,
    [pulls + "/42"]: created,
    [runs]: {
      json: {
        total_count: 2,
        check_runs: [
          { name: "Build", status: "in_progress" },
          { name: "Test", status: "completed", conclusion: "failure", html_url: checkUrl },
        ],
      },
    },
  });
  await start("sessions", {
    ...env,
    TMPDIR: root,
    WHALESHARK_TERMINAL_HOST: "detached",
  });
  const session = await startSession(await connect());
  const desktop = connectDesktop(socketPath);
  const git = createGitServerSource(desktop.server);
  try {
    await live(desktop);
    const summary = () =>
      desktop.source.getState()?.sessions.find((row) => row.id === session)?.pullRequest;
    expect(summary()).toBeNull();
    expect(await git.account()).toEqual({ ok: true, value: { state: "signed-in", login: "ada" } });
    expect(await git.getPullRequest(session)).toMatchObject({
      ok: true,
      value: { branch: "topic", upstream: false, pullRequest: null },
    });

    write(folder, "a", "second");
    const published = await git.publish(session, {
      title,
      body,
      draft: true,
      commit: { message, all: true },
    });
    if (!published.ok) throw new Error(published.failure.message);
    const commit = run("rev-parse", "HEAD");
    expect(remote("rev-parse", "topic")).toBe(commit);
    expect(remote("show", "topic:a")).toBe("second");
    expect(remote("log", "-1", "--format=%B", "topic")).toBe(message);
    const link = {
      number: 42,
      state: "draft",
      title,
      url: pull.html_url,
      head: "topic",
      headCommit: sha,
      base: "main",
      linkedBy: "published",
      checkedAt: expect.any(Number),
      checks: {
        summary: "failed",
        counts: { failed: 1, pending: 1, passed: 0, skipped: 0 },
        items: [
          { name: "Test", state: "failed", url: checkUrl },
          { name: "Build", state: "pending", url: null },
        ],
        truncated: false,
      },
    };
    expect(published.value).toEqual({
      created: true,
      commit,
      pushed: { remote: "origin", branch: "topic" },
      pullRequest: link,
    });
    await until(() => summary()?.number === 42, "the session's pull request in the directory");
    expect(summary()).toEqual({
      number: 42,
      state: "draft",
      checks: "failed",
      failed: 1,
      pending: 1,
    });
    expect(await git.getPullRequest(session)).toMatchObject({
      ok: true,
      value: { upstream: true, pullRequest: link },
    });
    expect(await git.refreshPullRequest(session, true)).toMatchObject({
      ok: true,
      value: { pullRequest: link },
    });
    const creates = gh.api().filter((call) => call.input);
    expect(creates).toHaveLength(1);
    expect(JSON.parse(creates[0]!.input)).toEqual({
      title,
      body,
      draft: true,
      head: "topic",
      base: "main",
    });
  } finally {
    git.close();
    desktop.close();
  }
}, 120_000);
