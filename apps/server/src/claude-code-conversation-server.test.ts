import type { KnownItem } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import { steerClosingText, steerReply } from "./claude-code-stand-in-scripts.ts";
import {
  connect,
  known,
  start,
  startSession,
  states,
  timeline,
  useSessionServers,
  waitForEmptyQueue,
  waitForTimeline,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

const items = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));

test("a steer during the second call is one user item after it, answered, in one turn", async () => {
  await start();
  const client = await connect();
  const session = await startSession(client, claudeCodeId, undefined, "full-access");
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text: "steer" });
  await waitForTimeline(
    session,
    async () => {
      const list = await items(client, session);
      return list.filter((item) => item.kind === "tool").length >= 2 ? list : undefined;
    },
    60000,
    () => "Timed out waiting for the second call",
  );
  await client.client.call("sessions.send", {
    session,
    text: "Also reply blue",
    delivery: "steer",
  });
  await waitForEmptyQueue(client, session);
  const list: KnownItem[] = await items(client, session);
  const steered = list.findIndex((item) => item.kind === "user" && item.text === "Also reply blue");
  expect(steered).toBeGreaterThan(2);
  expect(list[steered - 1]).toMatchObject({ kind: "tool" });
  expect(list[steered + 1]).toMatchObject({ kind: "agent", text: steerReply("Also reply blue") });
  expect(list.filter((item) => item.kind === "user")).toHaveLength(2);
  expect(list.at(-1)).toMatchObject({ kind: "agent", text: steerClosingText });
  expect(states(client, session, from).filter((state) => state !== "working")).toEqual(["done"]);
  expect(list.filter((item) => item.kind === "turn-end")).toEqual([]);
});
