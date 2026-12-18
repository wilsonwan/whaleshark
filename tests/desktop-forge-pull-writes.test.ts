import { forgeCommentFooter } from "../packages/protocol/src/index";
import { expect, test } from "vite-plus/test";
import { answers, line, merged, path } from "../apps/server/src/forge-pull-write-test-support";
import { date, thread } from "../apps/server/src/forge-read-test-support";
import {
  changes,
  hostile,
  login,
  marked,
  repository,
} from "../apps/server/src/forge-write-test-support";
import { none, prepare, sha } from "../apps/server/src/pull-request-test-support";
import {
  addProject,
  connect,
  root,
  socketPath,
  start,
  useSessionServers,
} from "../apps/server/src/test-session-server";
import { connectDesktop, live } from "./desktop-support";

useSessionServers();

test("the desktop submits a review with a range, resolves a thread and squashes the reviewed head", async () => {
  const { gh, env, answers: base } = prepare();
  gh.answer(none, { ...base, ...answers });
  await start("sessions", { ...env, TMPDIR: root, WHALESHARK_TERMINAL_HOST: "detached" });
  const project = await addProject(await connect());
  const desktop = connectDesktop(socketPath);
  try {
    await live(desktop);
    const forge = desktop.source.forge(project);
    const destination = { repository, login, number: 42 };
    expect(
      await forge.review({
        ...destination,
        event: "approve",
        commit: sha,
        body: "Looks good.",
        comments: [line],
      }),
    ).toEqual({
      ok: true,
      value: { review: { state: "approved", submittedAt: Date.parse(date) } },
    });
    expect(
      await forge.resolveThread({ ...destination, thread: thread.id, resolved: true }),
    ).toEqual({
      ok: true,
      value: { thread: { id: thread.id, resolved: true } },
    });
    expect(
      await forge.merge({
        ...destination,
        expectedHead: sha,
        method: "squash",
        title: "Combine changes",
        message: hostile,
      }),
    ).toEqual({ ok: true, value: { merged: true, commit: merged.json.sha } });
    expect(changes(gh)).toEqual([
      {
        method: "POST",
        endpoint: path + "/reviews",
        body: {
          event: "APPROVE",
          commit_id: sha,
          body: "Looks good.\n\n" + forgeCommentFooter,
          comments: [
            {
              path: line.path,
              side: "LEFT",
              line: 7,
              start_line: 3,
              start_side: "LEFT",
              body: marked,
            },
          ],
        },
      },
      {
        method: "POST",
        endpoint: "graphql",
        body: {
          query: expect.stringContaining("mutation ResolveReviewThread"),
          variables: { input: { threadId: thread.id } },
        },
      },
      {
        method: "PUT",
        endpoint: path + "/merge",
        body: {
          sha,
          merge_method: "squash",
          commit_title: "Combine changes",
          commit_message: hostile,
        },
      },
    ]);
  } finally {
    desktop.close();
  }
}, 60000);
