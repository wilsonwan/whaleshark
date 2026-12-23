import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { sinkVariable } from "../fake-tool-scripts.ts";
import {
  addProject,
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

test("the largest page survives a restart, and both forms of a given secret are scrubbed before the result, item and storage", async () => {
  const server = await start("sessions", { [sinkVariable]: sink.path });
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "fake", project);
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
  const secretSession = await startSession(client, "fake", project);
  const token = randomUUID();
  const value = token + '"\\é';
  const original = "Report " + value + " " + JSON.stringify(value).slice(1, -1);
  const source = join(folder, "private.html");
  writeFileSync(source, original);
  await client.client.call("sessions.send", { session: secretSession, text: "tools-page-secret" });
  const [request] = await waitForOpenRequests(client, secretSession);
  await client.client.call("sessions.answer", {
    session: secretSession,
    request: request!.request,
    answer: { kind: "secret", value },
  });
  await waitForState(client, secretSession, "done");
  const title = "Report [secret] [secret]";
  const { pages: secretPages } = await client.client.call("pages.list", {
    session: secretSession,
  });
  expect(secretPages).toHaveLength(2);
  const outcomes = sink.ended("show_page").slice(1);
  expect(outcomes).toHaveLength(2);
  const items = known(await timeline(client, secretSession)).filter((item) => item.kind === "page");
  expect(items).toHaveLength(2);
  for (const [index, secretPage] of secretPages.entries()) {
    const secretHtml = index === 0 ? title : "<p>" + title + "</p>";
    const size = Buffer.byteLength(secretHtml);
    expect(secretPage).toMatchObject({ title, size });
    expect(items).toContainEqual(expect.objectContaining({ page: secretPage.id, title, size }));
    expect(outcomes[1 - index]?.outcome).toBe(
      "result: " +
        JSON.stringify({ page: secretPage.id, title, size, replaced: false, version: 1 }),
    );
    expect(
      await client.client.call("pages.read", { session: secretSession, page: secretPage.id }),
    ).toEqual({ page: secretPage, html: secretHtml });
  }
  expect(readFileSync(source, "utf8")).toBe(original);
  await stop(server);
  expect(server.stderr()).not.toMatch(/Daily totals|report\.html/);
  for (const text of [token, "Report", "private.html", "[secret]", "<p>"])
    expect(server.stderr()).not.toContain(text);
  for (const entry of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile())
      expect(readFileSync(join(entry.parentPath, entry.name)).includes(token), entry.name).toBe(
        false,
      );
  }
  writeFileSync(join(dataDir, "pages", randomUUID()), "stray");
  await start();
  expect(readdirSync(join(dataDir, "pages"))).toHaveLength(3);
  const second = await connect();
  expect(await second.client.call("pages.read", { session, page })).toEqual({
    page: pages[0],
    html,
  });
});
