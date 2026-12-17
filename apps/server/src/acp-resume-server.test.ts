import { rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test, vi } from "vite-plus/test";
import type { AcpHooks } from "./acp-hooks.ts";
import { historyText, waitingKinds, waitingTitle } from "./acp-stand-in-scripts.ts";
import {
  begin,
  lastAgentText,
  standInSessions,
  storedReference,
  waitUntilGroupGone,
} from "./acp-server-support.ts";

import { antigravity } from "./antigravity.ts";
import { conversationGoneText } from "./sessions.ts";

import {
  agentPids,
  connect,
  home,
  known,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
} from "./test-session-server.ts";
import { type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

async function openSession(hooks: AcpHooks) {
  const server = await begin();
  const client = await connect();
  const session = await startSession(client, hooks.id);
  return { server, client, session };
}

const itemsOf = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));

describe("a conversation Antigravity cannot find", () => {
  const hooks = antigravity;
  test("fails the turn, clears the reference, and the next send starts a new conversation", async () => {
    const first = await begin();
    let client = await connect();
    const session = await startSession(client, hooks.id);
    expect(await turn(client, session, "default")).toBe("done");
    await stop(first);
    const reference = storedReference(session) as string;
    rmSync(join(home, ".acp-stand-in", reference));

    const second = await begin();
    client = await connect();
    expect(await turn(client, session, "history")).toBe("error");
    expect((await itemsOf(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: conversationGoneText,
    });
    expect(second.stderr()).toContain(
      `Cleared the agent's reference for session ${session}: the agent could not find its conversation`,
    );
    await waitUntilGroupGone(agentPids(second, session)[0] as number);
    await stop(second);
    expect(storedReference(session)).toBeNull();

    await begin();
    client = await connect();
    expect(await turn(client, session, "history")).toBe("done");
    expect(lastAgentText(await itemsOf(client, session))).toBe(historyText(0));
    expect(storedReference(session)).not.toBeNull();
    expect(standInSessions()).toHaveLength(1);
  });
});

describe("tool calls of Antigravity that still wait for their details", () => {
  const hooks = antigravity;
  const expectCancelled = async (client: ProtocolClient, session: string) => {
    const tools = (await itemsOf(client, session)).filter((item) => item.kind === "tool");
    expect(tools.map((item) => [item.tool, item.status])).toEqual(
      waitingKinds.map((kind) => [
        expect.objectContaining({ kind: "other", name: waitingTitle(kind) }),
        "cancelled",
      ]),
    );
  };

  test("a stop of the server keeps each, and the next start shows them as cancelled", async () => {
    const { server, client, session } = await openSession(hooks);
    await client.client.call("sessions.send", { session, text: "waiting-deaf" });
    await waitForAgentItem(client, session);
    await stop(server);
    await begin();
    await expectCancelled(await connect(), session);
  });
});
