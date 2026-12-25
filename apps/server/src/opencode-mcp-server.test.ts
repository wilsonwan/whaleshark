import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
import {
  holdReason,
  secretHashPrefix,
  secretLabel,
  sinkVariable,
  toolsMessageText,
} from "./fake-tool-scripts.ts";
import { FakeSink } from "./tools/test-sink.ts";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  folder,
  home,
  known,
  root,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";
import { storedFiles } from "./test-support.ts";
import type { Rule } from "./opencode-permissions.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

async function fixture(scenario = "opencode") {
  const sink = await FakeSink.open(join(root, "mcp.sock"));
  onTestFinished(() => sink.close());
  const server = await start(scenario, { [sinkVariable]: sink.path });
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "opencode", project, "ask");
  const send = (text: string) => client.client.call("sessions.send", { session, text });
  const items = async () => known(await timeline(client, session));
  const play = (text: string) => turn(client, session, text);
  const rules = () => {
    const store = join(home, ".opencode-stand-in");
    const name = readdirSync(store).find((name) => name.startsWith("ses_") && !name.includes("."))!;
    return (JSON.parse(readFileSync(join(store, name), "utf8")) as { permissions: Rule[] })
      .permissions;
  };
  const privateFiles = (needles: string[]) => {
    const texts = [server.stderr(), server.stdout()];
    const files = storedFiles(dataDir, home, folder).map(({ bytes }) => bytes);
    for (const content of [...texts, ...files])
      for (const needle of needles) expect(content.includes(needle)).toBe(false);
  };
  const privateOutput = async (...needles: string[]) => {
    const seen = JSON.stringify([client.events, await items()]);
    for (const needle of needles) expect(seen.includes(needle)).toBe(false);
    privateFiles(needles);
  };
  const stopPrivate = async (...needles: string[]) => {
    await privateOutput(...needles);
    await stop(server);
    privateFiles(needles);
  };
  return {
    client,
    session,
    sink,
    server,
    send,
    play,
    items,
    project,
    rules,
    privateOutput,
    stopPrivate,
  };
}

async function status({ url, token }: { url: string; token: string }) {
  return (
    await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: { Authorization: `Bearer ${token}` },
    })
  ).status;
}

test("two private processes in one folder receive independent grants, reused between turns but not on resume", async () => {
  const { client, sink, play, project, items, privateOutput, stopPrivate } = await fixture();
  expect(await play("mcp-message")).toBe("done");
  expect(await play("mcp-echo")).toBe("done");
  expect((await items()).filter((i) => i.kind === "notice")).toMatchObject([
    { text: toolsMessageText },
  ]);
  const sibling = await startSession(client, "opencode", project, "ask");
  expect(await turn(client, sibling, "mcp-message")).toBe("done");
  const [first, second] = sink.toolsMessages();
  expect(sink.toolsMessages()).toHaveLength(2);
  expect(first.token === second.token).toBe(false);
  for (const grant of [first, second]) {
    expect(await status(grant)).toBe(415);
    for (const file of ["cmdline", "environ"])
      expect(readFileSync(`/proc/${grant.pid}/${file}`).includes(grant.token)).toBe(false);
    expect(readFileSync(`/proc/${grant.pid}/environ`, "utf8")).toContain(
      '"location_idle_timeout":false',
    );
  }
  await privateOutput(first.token, first.token.slice(0, 20), first.token.slice(20), second.token);
  process.kill(first.pid, "SIGTERM");
  await vi.waitFor(async () => expect(await status(first)).toBe(401), { timeout: 10000 });
  expect(await status(second)).toBe(415);
  expect(await play("mcp-message")).toBe("done");
  const next = sink.toolsMessages()[2];
  expect(next.token === first.token).toBe(false);
  expect(await status(next)).toBe(415);
  expect(await status(first)).toBe(401);
  await stopPrivate(first.token, next.token, second.token);
});

test("discovery prompts for a human secret, returning only its digest; a subsequent stop cancels the request", async () => {
  const { client, session, sink, send, items, stopPrivate } = await fixture();
  await send("mcp-find-secret");
  const [request] = await waitForOpenRequests(client, session);
  expect(request.details).toMatchObject({ kind: "secret", label: secretLabel });
  const value = randomBytes(24).toString("hex");
  await client.client.call("sessions.answer", {
    session,
    request: request.request,
    answer: { kind: "secret", value },
  });
  await waitForState(client, session, "done");
  expect((await items()).at(-1)).toMatchObject({
    text: secretHashPrefix + createHash("sha256").update(value).digest("hex"),
  });
  await send("mcp-find-secret");
  await waitForOpenRequests(client, session);
  await client.client.call("sessions.stop", { session });
  await sink.waitFor(() => sink.ended("ask_for_secret")[1], "cancelled secret");
  expect((await items()).filter((i) => i.kind === "request")).toMatchObject([
    { outcome: "answered" },
    { outcome: "cancelled" },
  ]);
  expect(await status(sink.toolsMessages()[0])).toBe(415);
  await stopPrivate(value, sink.toolsMessages()[0].token);
});

test("a hold stays with the calling session for one minute", async () => {
  const { client, session, sink, send } = await fixture();
  const before = Date.now();
  await send("mcp-hold");
  await sink.waitFor(() => sink.ended("keep_working")[0], "hold");
  const data = await entityData(client, "session", session);
  expect(data).toMatchObject({ state: "working", hold: { reason: holdReason } });
  expect(data.hold!.until).toBeGreaterThanOrEqual(before + 60000);
  expect(data.hold!.until).toBeLessThanOrEqual(Date.now() + 60000);
});

test("real approval handling survives reconnect and new document denials win at the next turn", async () => {
  const { client, session, send, items, rules, play, sink, server } = await fixture();
  await send("mcp-ask reconnect");
  await server.waitForLog(new RegExp(`Reconnecting to OpenCode for session ${session}`));
  const [request] = await waitForOpenRequests(client, session);
  expect(JSON.stringify(request.details)).toContain("whaleshark_terminal_create");
  const denials = ["show_message", "terminal_create"].map((name) => ({
    action: "whaleshark_" + name,
    resource: "*",
    effect: "deny",
  }));
  writeFileSync(
    join(folder, "opencode.json"),
    JSON.stringify({ permissions: [denials[0]], agents: { build: { permissions: [denials[1]] } } }),
  );
  await client.client.call("sessions.answer", {
    session,
    request: request.request,
    answer: { kind: "approval", choice: "reject" },
  });
  await waitForState(client, session, "done");
  expect(await play("mcp-ask")).toBe("done");
  expect(rules().slice(-2)).toEqual(denials);
  expect((await items()).filter((i) => i.kind === "agent").slice(-2)).toMatchObject([
    { text: "Denied" },
    { text: "Denied" },
  ]);
  await client.client.call("sessions.setMode", { session, mode: "full-access" });
  expect(rules()).toEqual([{ action: "*", resource: "*", effect: "allow" }]);
  expect(await play("mcp-ask")).toBe("done");
  expect(sink.toolsMessages()).toHaveLength(1);
});

test("stopping an approval leaves the grant available to the next turn", async () => {
  const { client, session, send, items, play, sink } = await fixture();
  await send("mcp-ask");
  await waitForOpenRequests(client, session);
  await client.client.call("sessions.stop", { session });
  await vi.waitFor(
    async () =>
      expect((await items()).filter((item) => item.kind === "request")).toMatchObject([
        { outcome: "cancelled" },
      ]),
    { timeout: 10000 },
  );
  expect(await play("mcp-message")).toBe("done");
  expect(sink.toolsMessages()).toHaveLength(1);
});

test.each([
  "clash",
  "unreadable",
  "unsupported",
  "refused",
  "lost",
  "late-clash",
  "missing",
  "shutdown",
])("%s releases immediately and never retries", async (scenario) => {
  const { client, server, sink, play, items, rules, stopPrivate } = await fixture(
    "opencode-mcp-" + scenario,
  );
  const delivered = ["late-clash", "missing", "shutdown"].includes(scenario);
  const sent = delivered || ["refused", "lost"].includes(scenario);
  expect(
    (await client.client.call("agents.list", {})).agents.find((a) => a.id === "opencode"),
  ).toMatchObject({ tools: true });
  expect(await play("hello")).toBe("done");
  expect(rules().some((r) => r.action === "whaleshark_show_message")).toBe(delivered);
  expect(await play("hello")).toBe("done");
  expect(await play("hello")).toBe("done");
  expect(rules()).toEqual([
    { action: "*", resource: "*", effect: "ask" },
    { action: "subagent", resource: "*", effect: "deny" },
  ]);
  const text =
    (delivered ? "OpenCode dropped" : "OpenCode did not take") +
    " Whaleshark's tools in this session." +
    (scenario === "clash" ? " A server named whaleshark is already configured." : "");
  expect((await items()).filter((i) => i.kind === "notice")).toMatchObject([{ text }]);
  expect(server.stderr().split(text)).toHaveLength(2);
  expect(sink.toolsMessages()).toHaveLength(Number(sent));
  if (sent) {
    const grant = sink.toolsMessages()[0];
    expect(await status(grant)).toBe(401);
    await stopPrivate(grant.token);
  }
});

test("stop cancels a pending registration without submitting the prompt", async () => {
  const { client, session, sink, send, items, play } = await fixture("opencode-mcp-hang");
  await send("mcp-message");
  const grant = await sink.waitFor(() => sink.toolsMessages()[0], "pending registration");
  await client.client.call("sessions.stop", { session });
  await vi.waitFor(async () => expect(await status(grant)).toBe(401), { timeout: 5000 });
  expect((await items()).some((i) => i.kind === "agent")).toBe(false);
  expect(await play("hello")).toBe("done");
  expect(sink.toolsMessages()).toHaveLength(1);
});

test("an outdated installation still advertises adapter support", async () => {
  await start("opencode-outdated");
  const client = await connect();
  expect(
    (await client.client.call("agents.list", {})).agents.find((a) => a.id === "opencode"),
  ).toMatchObject({ tools: true, state: "outdated" });
});
