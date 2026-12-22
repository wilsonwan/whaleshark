import { expect, test, vi } from "vite-plus/test";
import { FakeSocket } from "../apps/desktop/src/fake-socket";
import { ServerConnection } from "../apps/desktop/src/server-connection";
import { appFailures } from "../apps/web/src/sessions/project-actions";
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
import { connectDesktop, connectPage, live, until } from "./desktop-support";

useSessionServers();

test.each(["manual", "suggested"])(
  "publish pushes the session's change with %s text and brings its checks into the desktop directory",
  publishFromDesktop,
  120_000,
);

async function publishFromDesktop(mode: string) {
  const { env, run, remote, gh, answers } = prepare();
  const suggested = mode === "suggested";
  const title = suggested ? "Update topic" : "Update the first example";
  const body = suggested
    ? "Review `@alice` and `@org/team`."
    : "Use the new wording.\n\nSee example a.\n";
  const message = suggested ? title : "Revise example a";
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
    expect(await git.account()).toEqual({
      ok: true,
      value: { state: "signed-in", login: "ada" },
    });
    expect(await git.getPullRequest(session)).toMatchObject({
      ok: true,
      value: { branch: "topic", upstream: false, pullRequest: null },
    });

    write(folder, "a", "second");
    let fields: { title: string; body: string; base?: string } = { title, body };
    if (suggested) {
      const before = run("rev-parse", "HEAD");
      const proposal = await git.generate(session, { base: "main", includeChanges: true });
      if (!proposal.ok) throw new Error(proposal.failure.message);
      expect(proposal.value).toEqual({ title, body, base: "main", generated: true, cut: false });
      expect(run("rev-parse", "HEAD")).toBe(before);
      expect(run("diff", "--name-only")).toBe("a");
      expect(remote("branch", "--list")).toBe("");
      expect(gh.api().filter((call) => call.input)).toEqual([]);
      expect(summary()).toBeNull();
      fields = {
        title: proposal.value.title,
        body: proposal.value.body,
        base: proposal.value.base,
      };
    }
    const published = await git.publish(session, {
      ...fields,
      draft: true,
      commit: { message: suggested ? fields.title : message, all: true },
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
          {
            name: "Test",
            state: "failed",
            result: "failed",
            url: checkUrl,
            startedAt: null,
            completedAt: null,
          },
          {
            name: "Build",
            state: "pending",
            result: null,
            url: null,
            startedAt: null,
            completedAt: null,
          },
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
      watch: null,
    });
    expect(await git.getPullRequest(session)).toMatchObject({
      ok: true,
      value: { upstream: true, pullRequest: link },
    });
    expect(await git.refreshPullRequest(session, true)).toMatchObject({
      ok: true,
      value: { pullRequest: link },
    });
    const creates = gh.api().filter((call) => call.input && call.args.includes(pulls));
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
}

test("the desktop waits 135 seconds for suggestions and 600 for Publish without repeating either", async () => {
  vi.useFakeTimers();
  let socket!: FakeSocket;
  const connection = new ServerConnection({
    socket: "test",
    app: { name: "desktop", version: "0.0.0" },
    openCarrier(events) {
      socket = new FakeSocket(events);
      return {
        write: (bytes) => socket.write(bytes),
        unsentBytes: () => socket.unsent,
        close: () => {
          socket.closed = true;
        },
      };
    },
  });
  const page = connectPage(connection);
  page.source.close();
  const git = createGitServerSource(page.server);
  try {
    connection.start();
    socket.hello();
    await vi.advanceTimersByTimeAsync(0);
    const session = "😀".repeat(200);
    const base = "é".repeat(127) + "x";
    for (const invalid of ["", session + "x"])
      expect(await git.generate(invalid, { includeChanges: false })).toMatchObject({
        ok: false,
        failure: { code: "invalid_params" },
      });
    for (const invalid of ["", "bad..name", base + "x"])
      expect(await git.generate("s", { includeChanges: false, base: invalid })).toMatchObject({
        ok: false,
        failure: { code: "invalid_params" },
      });
    const answered = vi.fn();
    void git.publish("s1", { title: "Save", body: "", draft: false }).then(answered);
    const proposal = vi.fn();
    void git.generate(session, { base, includeChanges: false }).then(proposal);
    await vi.advanceTimersByTimeAsync(134_999);
    expect(proposal).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(proposal).toHaveBeenCalledWith({ ok: false, failure: { message: appFailures.timeout } });
    expect(
      socket.requests().filter((request) => request.method === "pullRequests.generate"),
    ).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(599_999 - 135_000);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(answered).toHaveBeenCalledWith({ ok: false, failure: { message: appFailures.timeout } });
    expect(
      socket.requests().filter((request) => request.method === "pullRequests.publish"),
    ).toHaveLength(1);
  } finally {
    git.close();
    connection.close();
    vi.useRealTimers();
  }
});
