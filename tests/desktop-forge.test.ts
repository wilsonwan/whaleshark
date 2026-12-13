import { expect, test } from "vite-plus/test";
import {
  account,
  comment,
  detail,
  issue,
  pull,
  search,
  answer,
} from "../apps/server/src/forge-read-test-support";
import { none, prepare } from "../apps/server/src/pull-request-test-support";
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
test("the desktop reads lists and issue pages through the project server", async () => {
  const { env, gh, run } = prepare();
  gh.answer(none, {
    user: account,
    Search: [search([pull]), search([])],
    Issue: detail(issue),
    Comments: detail(issue),
    Bodies: answer({ nodes: [comment] }),
  });
  await start("sessions", { ...env, TMPDIR: root, WHALESHARK_TERMINAL_HOST: "detached" });
  const project = await addProject(await connect());
  const desktop = connectDesktop(socketPath);
  try {
    await live(desktop);
    const forge = desktop.source.forge(project);
    const list = await forge.pullRequests({ limit: 30 });
    const [, major, minor] = /git version (\d+)\.(\d+)/.exec(run("--version")) ?? [];
    if (Number(major) < 2 || (Number(major) === 2 && Number(minor) < 34)) {
      expect(list).toMatchObject({ ok: false, failure: { code: "git_unavailable" } });
      return;
    }
    expect(list).toMatchObject({ ok: true, value: { items: [{ number: 42, head: "topic" }] } });
    expect(await forge.pullRequests({ filter: { query: "is:private" } })).toMatchObject({
      ok: true,
      value: { items: [] },
    });
    const opened = await forge.issue({ number: 42 });
    if (!opened.ok) throw Error(opened.failure.message);
    const { commentPage } = opened.value.issue;
    expect(commentPage.next).toBeTruthy();
    expect(await forge.comments({ number: 42, cursor: commentPage.next! })).toMatchObject({
      ok: true,
      value: { items: [{ body: comment.body }] },
    });
  } finally {
    desktop.close();
  }
}, 60000);
