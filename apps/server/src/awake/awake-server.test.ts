import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  addProject,
  connect,
  entityData,
  root,
  socketPath,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "../test-session-server.ts";
import { agentWorks } from "../hold.ts";
import type { ProtocolClient, ServerProcess } from "../test-support.ts";
import { writeTestShell } from "../terminals/test-shell.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

const changes = (server: ServerProcess) =>
  server.stderr().match(/^Sleep (?:blocked|allowed)$/gm) ?? [];

const problemOf = (client: ProtocolClient) =>
  client.events
    .flatMap((event) => (event.name === "directory.changed" ? event.data.entities : []))
    .flatMap((entity) => (entity.kind === "machine" ? [entity.data.awakeProblem] : []))
    .at(-1);

test("a turn blocks sleep, a question and the end of a turn allow it, and the machine tells what is in the way", async () => {
  const server = await start("awake");
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "fake", project, "ask");
  expect(changes(server)).toEqual([]);
  await client.client.call("sessions.send", { session, text: "suggest-ask" });
  const [request] = await waitForOpenRequests(client, session);
  await vi.waitFor(() => expect(changes(server)).toEqual(["Sleep blocked", "Sleep allowed"]));
  const from = client.events.length;
  await client.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "approval", choice: "once" },
  });
  await waitForState(client, session, "done", from);
  await vi.waitFor(() =>
    expect(changes(server)).toEqual([
      "Sleep blocked",
      "Sleep allowed",
      "Sleep blocked",
      "Sleep allowed",
    ]),
  );
  await turn(client, session, "suggest");
  await vi.waitFor(() => expect(problemOf(client)).toBe("unavailable"));
  expect(server.stderr().match(/does not let the server keep it awake/g)).toHaveLength(1);

  await client.client.call("settings.update", { keepAwake: false });
  expect((await entityData(client, "settings", "machine")).keepAwake).toBe(false);
  expect(problemOf(client)).toBeUndefined();
  const before = changes(server).length;
  await turn(client, session, "suggest");
  expect(changes(server)).toHaveLength(before);
  await stop(server);
});

test("a background job of a session blocks sleep until it ends", async () => {
  const server = await start("awake", { SHELL: writeTestShell(join(root, "bin")) });
  const client = await connect();
  const session = await startSession(client);
  await client.client.call("terminals.list", { watch: true });
  const size = { cols: 80, rows: 24 };
  const plain = await client.client.call("terminals.create", { target: { session }, ...size });
  expect(changes(server)).toEqual([]);
  expect(await agentWorks(socketPath)).toBe(false);
  const { terminal } = await client.client.call("terminals.create", {
    target: { session },
    ...size,
    job: "Tests",
  });
  await vi.waitFor(() => expect(changes(server)).toEqual(["Sleep blocked"]));
  expect(await agentWorks(socketPath)).toBe(true);
  await client.client.call("terminals.close", { terminal: terminal.id });
  await vi.waitFor(() => expect(changes(server)[1]).toBe("Sleep allowed"));
  await client.client.call("terminals.close", { terminal: plain.terminal.id });
  await stop(server);
});
