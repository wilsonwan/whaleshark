import { expect, test, vi } from "vite-plus/test";
import { folder, firstAgentPid } from "./test-session-server.ts";
import {
  useTerminalServers,
  startTerminalServer,
  terminalClient,
  addProject,
  createTerminal,
  attach,
} from "./terminals/test-terminal-server.ts";

vi.setConfig({ testTimeout: 120_000 });

useTerminalServers();

test("an agent, a terminal and a background job are accounted for on their own sessions", async () => {
  const server = await startTerminalServer();
  const client = await terminalClient();
  const project = await addProject(client, folder);
  const create = async () =>
    (await client.client.call("sessions.start", { project, agent: "fake" })).session.id;
  const agent = await create();
  const session = await create();
  await client.client.call("sessions.send", { session: agent, text: "slow" });
  await firstAgentPid(server, agent);
  const terminal = await createTerminal(client, { session });
  await attach(client, terminal.id, 1);
  expect(terminal).not.toHaveProperty("shellPid");
  const jobSession = await create();
  const job = await client.client.call("terminals.create", {
    target: { session: jobSession },
    cols: 80,
    rows: 24,
    job: "Tests",
  });
  await attach(client, job.terminal.id, 2);
  const result = await client.client.call("computer.use", {});
  expect(result.sessions.map((row) => row.session).sort()).toEqual(
    [agent, session, jobSession].sort(),
  );
  for (const row of result.sessions) expect(row.bytes).toBeGreaterThan(0);
});
