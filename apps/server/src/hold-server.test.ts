import { expect, test, vi } from "vite-plus/test";
import { antigravity } from "./antigravity.ts";
import { begin } from "./acp-server-support.ts";
import { agentWorks } from "./hold.ts";
import {
  addProject,
  connect,
  socketPath,
  startSession,
  useSessionServers,
  waitForState,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

test("tells a server on which an agent works from an idle one", async () => {
  await begin();
  const client = await connect();
  const session = await startSession(client, antigravity.id, await addProject(client));
  expect(await agentWorks(socketPath)).toBe(false);
  await client.client.call("sessions.send", { session, text: "slow" });
  await waitForState(client, session, "working");
  expect(await agentWorks(socketPath)).toBe(true);
});
