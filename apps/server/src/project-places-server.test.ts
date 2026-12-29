import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  allowUsage,
  connect,
  entityData,
  folder,
  home,
  refusal,
  root,
  start,
  startSession,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

function make(...paths: string[]) {
  for (const path of paths) mkdirSync(path, { recursive: true });
}

function noteWork(cwd: string, at: number) {
  const history = join(home, ".claude/projects/notes");
  make(history);
  const row = {
    type: "assistant",
    timestamp: new Date(at).toISOString(),
    cwd,
    requestId: `request-${at}`,
    message: {
      id: `message-${at}`,
      model: "claude-test",
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  };
  writeFileSync(join(history, `${at}.jsonl`), JSON.stringify(row) + "\n");
}

const places = (client: ProtocolClient) =>
  vi.waitFor(async () => {
    const found = await client.client.call("projects.places", {});
    expect(found.complete).toBe(true);
    return found;
  });

test("it gives the folders where agents worked, then those in the usual folder, and no project", async () => {
  const now = Date.now();
  const [notes, buoy, api, sub, nested] = [
    join(home, "notes"),
    join(home, "projects/buoy"),
    join(home, "projects/api"),
    join(folder, "services"),
    join(folder, "vendor/tool"),
  ];
  make(notes, buoy, api, sub, join(nested, ".git"), join(home, "projects/.hidden"));
  make(join(home, ".cache/tree"), join(home, "projects/linked"), join(home, "elsewhere"));
  writeFileSync(join(home, "projects/linked/.git"), "gitdir: elsewhere");
  symlinkSync(join(home, "elsewhere"), join(home, "projects/link"));
  noteWork(notes, now - 1000);
  noteWork(buoy, now - 9000);
  noteWork(nested, now - 5000);
  for (const path of [
    folder,
    sub,
    home,
    join(home, "gone"),
    join(home, ".cache/tree"),
    join(home, "projects/linked"),
  ])
    noteWork(path, now - 100 - path.length);
  await start("sessions");
  const client = await connect();
  await client.client.call("projects.add", { path: folder });
  expect(await places(client)).toEqual({
    home,
    before: [
      { path: notes, used: now - 1000 },
      { path: nested, used: now - 5000 },
      { path: buoy, used: now - 9000 },
    ],
    usual: "~/projects",
    inUsual: [{ path: api, used: null }],
    complete: true,
  });
});

test("folders are found before Usage asked and after a yes, but not after a no, and reach no report", async () => {
  const now = Date.now();
  const notes = join(home, "notes");
  make(notes);
  noteWork(notes, now - 1000);
  await start("sessions");
  const client = await connect();
  const range = { since: now - 60_000, until: now + 60_000, by: "model", scope: "all" } as const;
  const report = () => client.client.call("usage.report", range);
  const before = [{ path: notes, used: now - 1000 }];
  expect((await places(client)).before).toEqual(before);
  const unanswered = await report();
  expect(unanswered).toMatchObject({ rows: [], totals: { turns: 0 } });
  expect(unanswered.scanning).toBeUndefined();
  expect((await client.client.call("usage.sources", {})).agents).toContainEqual(
    expect.objectContaining({ agent: "claudecode", history: true }),
  );
  await allowUsage(client, "claudecode");
  await vi.waitFor(async () => expect((await report()).totals.turns).toBe(1));
  expect((await places(client)).before).toEqual(before);
  await client.client.call("settings.update", { usageSources: { claudecode: false } });
  expect((await places(client)).before).toEqual([]);
  expect((await report()).totals.turns).toBe(0);
});

test("a removed project is a folder where agents worked before", async () => {
  await start("sessions");
  const client = await connect();
  const { id } = (await client.client.call("projects.add", { path: folder })).project;
  expect((await places(client)).before).toEqual([]);
  await client.client.call("projects.remove", { id });
  expect((await places(client)).before).toMatchObject([{ path: folder }]);
});

test("the folder for new projects is a setting of the computer", async () => {
  await start("sessions");
  const client = await connect();
  const set = (projectsFolder: string | null) =>
    client.client.call("settings.update", { projectsFolder });
  for (const wrong of ["code", "~", "~/", "~//code", "~ada/code", "/a\nb", ""])
    expect((await refusal(set(wrong))).code, wrong).toBe("invalid_params");
  await set("~/deep/code");
  expect(existsSync(join(home, "deep"))).toBe(false);
  await client.client.call("projects.create", { name: "atlas" });
  expect(existsSync(join(home, "deep/code/atlas"))).toBe(true);
  make(join(home, "deep/code/other"));
  expect(await places(client)).toMatchObject({
    usual: "~/deep/code",
    inUsual: [{ path: join(home, "deep/code/other") }],
  });
  await set(join(root, "work"));
  await client.client.call("projects.create", { name: "atlas" });
  expect(existsSync(join(root, "work/atlas"))).toBe(true);
  await set(null);
  await client.client.call("projects.create", { name: "atlas" });
  expect(existsSync(join(home, "projects/atlas"))).toBe(true);
});

test("a session asks about trust only once its folder holds something to trust", async () => {
  await start("sessions");
  const client = await connect();
  const { id: project } = (await client.client.call("projects.add", { path: folder })).project;
  const holds = () => client.client.call("projects.toTrust", { project });
  expect(await holds()).toEqual({ holds: false });
  const session = await startSession(client, "fake", project);
  await client.client.call("sessions.send", { session, text: "default" });
  await waitForState(client, session, "done");
  expect((await entityData(client, "project", project)).trust).toBe("ask");

  writeFileSync(join(folder, "CLAUDE.md"), "Whistle while you work.");
  expect(await holds()).toEqual({ holds: true });
  await client.client.call("sessions.send", { session, text: "default" });
  const [request] = await waitForOpenRequests(client, session);
  expect(request?.details.kind).toBe("trust");
  const missing = client.client.call("projects.toTrust", {
    project: "246811cc-340b-44c3-a90a-0281ec370647",
  });
  expect((await refusal(missing)).code).toBe("not_found");
});
