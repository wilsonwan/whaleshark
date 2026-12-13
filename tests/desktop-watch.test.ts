import { expect, test } from "vite-plus/test";
import { none, open, prepare, pull } from "../apps/server/src/pull-request-test-support";
import { failedStatus, state } from "../apps/server/src/watch-test-support";
import {
  connect,
  root,
  socketPath,
  start,
  startSession,
  useSessionServers,
} from "../apps/server/src/test-session-server";
import { createGitServerSource } from "../apps/web/src/git/server-source";
import type { TimelineItem } from "../apps/web/src/timeline/model";
import { connectDesktop, live, until } from "./desktop-support";

useSessionServers();

test("the first watch check wakes the linked session and marks both timeline paths and the directory", async () => {
  const { env, gh, answers } = prepare();
  gh.answer(none, { ...answers, [open()]: { json: [pull] }, Watch: state([failedStatus]) });
  await start("sessions", { ...env, TMPDIR: root, WHALESHARK_TERMINAL_HOST: "detached" });
  const session = await startSession(await connect());
  const desktop = connectDesktop(socketPath);
  const git = createGitServerSource(desktop.server);
  const { source } = desktop;
  try {
    await live(desktop);
    const reading = await git.refreshPullRequest(session, true);
    if (!reading.ok || !reading.value.linkedRepository) throw Error(JSON.stringify(reading));
    const items: TimelineItem[] = [];
    const stop = source.subscribeTimeline(session, {
      item: (item) => items.push(item),
      reload: (page) => items.push(...page.items),
    });
    const marked = {
      kind: "user",
      automatic: "watch",
      automaticId: "42",
      text: expect.stringContaining("publish"),
    };
    expect(
      await source.watch({
        session,
        repository: reading.value.linkedRepository,
        number: 42,
        on: true,
      }),
    ).toMatchObject({ ok: true, value: { watch: { state: "on", by: "person" } } });
    const summary = () => source.getState()?.sessions.find((s) => s.id === session)?.pullRequest;
    await until(
      () =>
        summary()?.watch?.wakes === 1 &&
        items.some((i) => i.kind === "user" && i.automatic === "watch"),
      "a watch wake and its live message",
    );
    expect(summary()).toMatchObject({ number: 42, watch: { state: "on", wakes: 1 } });
    expect(items).toContainEqual(expect.objectContaining(marked));
    expect((await source.fetchTimeline(session)).items).toContainEqual(
      expect.objectContaining(marked),
    );
    stop();
  } finally {
    git.close();
    desktop.close();
  }
}, 120000);
