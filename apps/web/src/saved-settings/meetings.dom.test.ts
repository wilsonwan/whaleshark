import { meetingExamples } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { connectedState, fakeServer, flush, result } from "../test/server";
import { createKept } from "./kept";
import { createSync } from "./sync";

test.each(meetingExamples)("$says", async ({ now, computers, ends, differed }) => {
  localStorage.clear();
  const kept = createKept(
    () => localStorage,
    () => now,
  );
  const sync = createSync(kept, () => localStorage);
  for (const { computer, settings } of computers) {
    const fake = fakeServer(connectedState(1, "0.0.0", ["saved-settings"]));
    sync.follow(computer, fake.server);
    await flush();
    fake.replyTo("savedSettings.subscribe", result({ settings: [...settings] }));
    await flush();
    if (fake.requests.some(({ method }) => method === "savedSettings.put"))
      fake.replyTo("savedSettings.put", result({ refused: [] }));
    await flush();
  }
  const kepts = Object.fromEntries(kept.names().map((name) => [name, kept.get(name)]));
  expect(Object.keys(kepts).sort()).toEqual(Object.keys(ends).sort());
  for (const [name, { value, ...stamp }] of Object.entries(ends))
    expect(kepts[name]).toMatchObject({ value, stamp });
  expect(
    Object.fromEntries(
      sync.meetings.met().map(({ computer, had }) => [computer, had.map(({ setting }) => setting)]),
    ),
  ).toEqual(differed);
  sync.reset();
});
