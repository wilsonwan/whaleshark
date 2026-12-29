import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  addProject,
  connect,
  dataDir,
  refusal,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
} from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import { searchFileName } from "./index-file.ts";

vi.setConfig({ testTimeout: 120_000 });
useSessionServers();

const search = (client: ProtocolClient, query: string) =>
  client.client.call("sessions.search", { query });

test("finds words of conversations over the protocol, also after a restart, until their project goes", async () => {
  const server = await start();
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "fake", project);
  await turn(client, session, "default timeout after connection lost");
  await client.client.call("sessions.archive", { session, archived: true });

  const found = await search(client, "DEFAULT");
  expect(
    (await client.client.call("sessions.search", { query: "default", project: "other" })).places,
  ).toEqual([]);
  const inMission = { query: "default", mission: "m".repeat(22) };
  expect((await client.client.call("sessions.search", inMission)).places).toEqual([]);
  const reader = await connect();
  const quoted = await search(reader, '"connection lost" timeout');
  expect(quoted.places[0]?.line.filter((piece) => piece.found)).toEqual([
    { text: "timeout", found: true },
    { text: "connection lost", found: true },
  ]);
  expect((await search(reader, '"lost connection"')).places).toEqual([]);
  expect(found.complete).toBe(true);
  expect(found.places).toMatchObject([{ session }]);
  expect(found.places[0]!.line.filter((piece) => piece.found)).toMatchObject([
    { text: expect.stringMatching(/^default$/i) },
  ]);
  expect(found.sessions).toMatchObject([{ kind: "session", id: session }]);
  const { items } = await client.client.call("timeline.fetch", { session });
  expect(items.map(({ id }) => id)).toContain(found.places[0]!.item);
  expect((await search(client, "nowhere")).places).toEqual([]);
  expect((await refusal(client.client.call("sessions.search", { query: " " }))).code).toBe(
    "invalid_params",
  );

  const file = join(dataDir, searchFileName);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  await stop(server);
  writeFileSync(file, "damaged");
  await start();
  const again = await connect();
  expect((await search(again, "default")).places).toMatchObject([{ session }]);

  await again.client.call("projects.remove", { id: project });
  expect((await search(again, "default")).places).toEqual([]);
  await vi.waitFor(() => {
    for (const path of [file, `${file}-wal`])
      if (existsSync(path)) expect(readFileSync(path, "latin1")).not.toContain("default");
  });
});
