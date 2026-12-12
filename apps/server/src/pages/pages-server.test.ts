import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { sinkVariable } from "../fake-tool-scripts.ts";
import {
  connect,
  dataDir,
  folder,
  known,
  refusal,
  root,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "../test-session-server.ts";
import { FakeSink } from "../tools/test-sink.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

let sink: FakeSink;

beforeEach(async () => {
  sink = await FakeSink.open(join(root, "sink.sock"));
});

afterEach(async () => {
  await sink.close();
});

test("migration 13 backs up version 12 and a fake agent's largest page survives a restart", async () => {
  await stop(await start("real-twelve"));
  const server = await start("sessions", { [sinkVariable]: sink.path });
  const backups = readdirSync(join(dataDir, "backups"));
  expect(backups).toEqual([expect.stringMatching(/^server-v12-\d{8}T\d{6}Z\.db$/)]);
  const backup = new DatabaseSync(join(dataDir, "backups", backups[0]!), { readOnly: true });
  expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(12);
  backup.close();
  expect(server.stderr()).toContain("Running migration 13: store pages with sessions");
  const client = await connect();
  const session = await startSession(client);
  expect(await refusal(client.client.call("pages.list", { session: "missing" }))).toMatchObject({
    code: "not_found",
  });
  expect(
    await refusal(client.client.call("pages.read", { session, page: "missing" })),
  ).toMatchObject({ code: "not_found" });
  await client.client.call("timeline.subscribe", { session });
  const html = '"\\'.repeat(2 * 1024 * 1024);
  const file = join(folder, "report.html");
  writeFileSync(file, html);
  expect(await turn(client, session, "tools-page")).toBe("done");
  writeFileSync(file, "changed");
  expect(sink.ended("find_tools")[0]?.outcome).toContain("show_page:");
  expect(sink.ended("show_page")).toHaveLength(1);
  const { pages } = await client.client.call("pages.list", { session });
  expect(pages).toEqual([
    expect.objectContaining({ title: "Daily totals", size: 4194304, removed: false }),
  ]);
  const page = pages[0]!.id;
  const item = { kind: "page", page, title: "Daily totals", size: 4194304, removed: false };
  const events = client.events.flatMap((event) =>
    event.name === "timeline.changed" ? event.data.items : [],
  );
  expect(events).toContainEqual(expect.objectContaining(item));
  expect(known(await timeline(client, session))).toContainEqual(expect.objectContaining(item));
  expect(await client.client.call("pages.read", { session, page })).toEqual({
    page: pages[0],
    html,
  });
  await stop(server);
  expect(server.stderr()).not.toMatch(/Daily totals|report\.html/);
  writeFileSync(join(dataDir, "pages", randomUUID()), "stray");
  await start();
  expect(readdirSync(join(dataDir, "pages"))).toHaveLength(1);
  const second = await connect();
  expect(await second.client.call("pages.read", { session, page })).toEqual({
    page: pages[0],
    html,
  });
});

test("inline and file pages scrub both forms of a given secret before the result, item and storage", async () => {
  const server = await start("sessions", { [sinkVariable]: sink.path });
  const client = await connect();
  const session = await startSession(client);
  const token = randomUUID();
  const value = token + '"\\é';
  const original = "Report " + value + " " + JSON.stringify(value).slice(1, -1);
  const source = join(folder, "private.html");
  writeFileSync(source, original);
  await client.client.call("sessions.send", { session, text: "tools-page-secret" });
  const [request] = await waitForOpenRequests(client, session);
  await client.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "secret", value },
  });
  await waitForState(client, session, "done");
  const title = "Report [secret] [secret]";
  const { pages } = await client.client.call("pages.list", { session });
  expect(pages).toHaveLength(2);
  const outcomes = sink.ended("show_page");
  expect(outcomes).toHaveLength(2);
  const items = known(await timeline(client, session)).filter((item) => item.kind === "page");
  expect(items).toHaveLength(2);
  for (const [index, page] of pages.entries()) {
    const html = index === 0 ? title : "<p>" + title + "</p>";
    const size = Buffer.byteLength(html);
    expect(page).toMatchObject({ title, size });
    expect(items).toContainEqual(expect.objectContaining({ page: page.id, title, size }));
    expect(outcomes[1 - index]?.outcome).toBe(
      "result: " + JSON.stringify({ page: page.id, title, size, replaced: false }),
    );
    expect(await client.client.call("pages.read", { session, page: page.id })).toEqual({
      page,
      html,
    });
  }
  expect(readFileSync(source, "utf8")).toBe(original);
  await stop(server);
  for (const text of [token, "Report", "private.html", "[secret]", "<p>"])
    expect(server.stderr()).not.toContain(text);
  for (const entry of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile())
      expect(readFileSync(join(entry.parentPath, entry.name)).includes(token), entry.name).toBe(
        false,
      );
  }
});
