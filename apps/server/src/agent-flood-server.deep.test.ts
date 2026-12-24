import { maxItemBytes } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { floodBytes, floodOutput } from "./codex-stand-in-scripts.ts";
import { codexId } from "./codex.ts";
import {
  checkOrder,
  connect,
  home,
  known,
  pingDuringLoad,
  start,
  startSession,
  states,
  timeline,
  useSessionServers,
} from "./test-session-server.ts";
import { residentBytes } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

test("during a flood of Codex another connection is served, the text goes on in new items and the output ends truncated", async () => {
  await start("flood-codex");
  const client = await connect();
  const other = await connect();
  const session = await startSession(client, codexId);
  const ping = await pingDuringLoad(other);
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text: "flood" });
  do await ping();
  while (states(client, session, from).at(-1) !== "done");
  expect(await ping()).toBe(floodBytes);
  const items = known(await timeline(client, session));
  checkOrder(items);
  const texts = items.filter((item) => item.kind === "agent");
  expect(texts.length).toBeGreaterThan(1);
  let length = 0;
  for (const item of texts) {
    if (item.kind === "agent") {
      expect(item.streaming).toBe(false);
      length += item.text.length;
    }
  }
  expect(length).toBe(floodBytes);
  const command = items.at(-1);
  if (command?.kind !== "tool" || command.tool.kind !== "command") throw new Error("No command");
  expect(command.status).toBe("done");
  expect(command.tool.outputTruncated).toBe(true);
  expect(floodOutput().endsWith(command.tool.output ?? "")).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(command))).toBeLessThanOrEqual(maxItemBytes);
});

test("a flood of OpenCode keeps all text and the end of command output while another client gets a reply", async () => {
  const server = await start("flood-opencode", { WHALESHARK_TERMINAL_HOST: "detached" });
  const client = await connect();
  const session = await startSession(client, "opencode", undefined, "full-access");
  const other = await connect();
  const pid = server.child.pid as number;
  const before = residentBytes(pid);
  const from = client.events.length;
  const bytes = 27 * 1024 * 1024;
  const ping = await pingDuringLoad(other, home, bytes / 2);
  await client.client.call("sessions.send", { session, text: "flood" });
  let peak = before;
  do {
    await ping();
    peak = Math.max(peak, residentBytes(pid));
  } while (!states(client, session, from).includes("done"));
  expect(await ping()).toBe(bytes);
  expect(peak - before).toBeLessThan(512 * 1024 * 1024);
  const items = known(await timeline(client, session));
  checkOrder(items);
  const replies = items.filter((item) => item.kind === "agent");
  expect(replies.length).toBeGreaterThan(1);
  expect(replies.every((reply) => !reply.streaming && /^x+$/.test(reply.text))).toBe(true);
  expect(replies.reduce((sum, reply) => sum + reply.text.length, 0)).toBe(bytes);
  const last = items.at(-1);
  if (last?.kind !== "tool" || last.tool.kind !== "command") throw new Error("No command");
  expect(last.tool.outputTruncated).toBe(true);
  expect(last.tool.output?.endsWith("yyyend")).toBe(true);
});
