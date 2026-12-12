import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { sinkVariable } from "../apps/server/src/fake-tool-scripts.ts";
import { piExtension } from "../apps/server/src/pi-grant.ts";
import {
  addProject,
  agentPids,
  connect,
  entityData,
  home,
  root,
  known,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "../apps/server/src/test-session-server.ts";
import { FakeSink } from "../apps/server/src/tools/test-sink.ts";
import { turnStoppedText } from "../apps/server/src/tools/calls.ts";
import { digest } from "./pi-stand-in-tools.ts";

vi.setConfig({ testTimeout: 30000 });
useSessionServers();
let sink: FakeSink;
beforeEach(async () => {
  sink = await FakeSink.open(join(root, "report.sock"));
});
afterEach(async () => {
  await sink.close();
});

async function open(setup = "pi") {
  const server = await start(setup, { [sinkVariable]: sink.path });
  const client = await connect();
  const project = await addProject(client, "untrusted");
  const session = await startSession(client, "pi", project);
  const items = async () => known(await timeline(client, session));
  const grant = async (id = session) => {
    const pid = agentPids(server, id).at(-1);
    const { url, token } = await sink.waitFor(
      () => sink.toolsMessages().find((m) => m.pid === pid),
      "the grant",
    );
    return {
      token,
      pid,
      status: async () =>
        (await fetch(url, { method: "POST", headers: { Authorization: "Bearer " + token } }))
          .status,
    };
  };
  const privateOutput = async (...values: string[]) => {
    const needles = [
      ...values,
      ...sink.toolsMessages().flatMap(({ token }) => [token.slice(0, 21), token.slice(21)]),
    ];
    const check = (content: Buffer | string) =>
      expect(needles.some((value) => content.includes(value))).toBe(false);
    check(JSON.stringify([await items(), client.events]));
    await stop(server);
    check(server.stderr() + server.stdout());
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      check(path);
      if (entry.isFile()) check(readFileSync(path));
    }
  };
  return { server, client, session, project, items, grant, privateOutput };
}

test("an untrusted session keeps its grant private and replaces it on resume independently of a neighbour", async () => {
  const { server, client, session, project, items, grant, privateOutput } = await open();
  expect(await turn(client, session, "mcp-message")).toBe("done");
  const first = await grant();
  for (const name of ["cmdline", "environ"])
    expect(readFileSync(`/proc/${first.pid}/${name}`).includes(first.token)).toBe(false);
  expect(await first.status()).toBe(415);
  expect((await items()).filter((i) => i.kind === "notice")).toMatchObject([
    { text: "tools check" },
  ]);
  expect((await items()).filter((i) => i.kind === "tool")).toMatchObject([
    {
      status: "done",
      tool: { kind: "other", name: "mcp__whaleshark__show_message", output: "Shown." },
    },
  ]);
  expect(await turn(client, session, "mcp-info")).toBe("done");
  expect((await items()).at(-1)).toMatchObject({
    text: JSON.stringify({ path: piExtension, pipe: true, digest: digest(first.token) }),
  });
  const neighbour = await startSession(client, "pi", project);
  expect(await turn(client, neighbour, "mcp-message")).toBe("done");
  const second = await grant(neighbour);
  expect(first.token === second.token).toBe(false);
  expect((await items()).filter((i) => i.kind === "notice")).toHaveLength(1);
  expect(await turn(client, session, "exit")).toBe("done");
  await server.waitForLog(new RegExp(`process ${first.pid} of session ${session} ended`));
  expect(await turn(client, session, "mcp-message")).toBe("done");
  const resumed = await grant();
  expect(first.token === resumed.token).toBe(false);
  expect(await first.status()).toBe(401);
  expect(await second.status()).toBe(415);
  await privateOutput();
});

test("loaded tools return the dummy secret only to Pi", async () => {
  const { client, session, items, privateOutput } = await open();
  await client.client.call("sessions.send", { session, text: "mcp-find-secret" });
  const [request] = await waitForOpenRequests(client, session);
  expect(request?.details).toMatchObject({ kind: "secret", label: "check" });
  const value = randomBytes(24).toString("hex");
  await client.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "secret", value },
  });
  await waitForState(client, session, "done");
  expect((await items()).at(-1)).toMatchObject({ text: digest(value) });
  expect((await items()).filter((i) => i.kind === "tool")).toMatchObject([
    { tool: { name: "mcp__whaleshark__find_tools" } },
    { tool: { name: "mcp__whaleshark__ask_for_secret", output: "[secret]" } },
  ]);
  await privateOutput(value);
});

test("a stopped secret request sends a tool error", async () => {
  const { client, session, items } = await open();
  await client.client.call("sessions.send", { session, text: "mcp-find-secret" });
  await waitForOpenRequests(client, session);
  await client.client.call("sessions.stop", { session });
  const ended = await sink.waitFor(() => sink.ended("ask_for_secret")[0], "the error");
  expect(ended.outcome).toBe("tool error: " + turnStoppedText);
  expect((await items()).filter((i) => i.kind === "request")).toMatchObject([
    { outcome: "cancelled" },
  ]);
});

test("keep_working holds the session for one minute", async () => {
  const { client, session, items } = await open();
  const before = Date.now();
  await client.client.call("sessions.send", { session, text: "mcp-hold" });
  await expect
    .poll(async () => (await items()).at(-1), { timeout: 10000 })
    .toMatchObject({ kind: "agent", streaming: false });
  const data = await entityData(client, "session", session);
  expect(data).toMatchObject({ state: "working", hold: { reason: "check" } });
  expect(data.hold?.until).toBeGreaterThanOrEqual(before + 60000);
  expect(data.hold?.until).toBeLessThanOrEqual(Date.now() + 60000);
});

test("refusal gives one warning across two turns", async () => {
  const { server, client, session, items } = await open("pi-tools-refused");
  for (const text of ["tools-refused", "history"])
    expect(await turn(client, session, text)).toBe("done");
  const warning = "Pi could not load Whaleshark's tools for this session.";
  expect((await items()).filter((i) => i.kind === "notice")).toMatchObject([{ text: warning }]);
  expect(server.stderr().split(warning)).toHaveLength(2);
});

test("a token echoed on failed startup is scrubbed and revoked", async () => {
  const { client, session, grant, privateOutput } = await open("pi-failed-start");
  expect(await turn(client, session, "start")).toBe("error");
  expect(await (await grant()).status()).toBe(401);
  await privateOutput();
});

test("a dialog shows the question and options without the tools token", async () => {
  const { client, session, grant, privateOutput } = await open();
  await client.client.call("timeline.subscribe", { session });
  await client.client.call("sessions.send", { session, text: "mcp-dialog" });
  const [request] = await waitForOpenRequests(client, session);
  await grant();
  await privateOutput();
  expect(request?.details).toMatchObject({
    kind: "question",
    questions: [{ text: "Pick [secret]", options: [{ label: "Option [secret]" }] }],
  });
});

test("stdout, stderr, decoded keys, split deltas, tool data and shutdown stay private", async () => {
  const { client, session, items, grant, privateOutput } = await open();
  await client.client.call("timeline.subscribe", { session });
  expect(await turn(client, session, "mcp-echo")).toBe("done");
  await grant();
  expect((await items()).slice(-3)).toMatchObject([
    { tool: { input: '{"[secret]":"[secret]"}', output: "[secret]" } },
    { kind: "agent", text: "part [secret]." },
    { kind: "thinking", text: "part [secret]." },
  ]);
  expect(readdirSync(join(home, "pi-sessions"))).toHaveLength(1);
  await privateOutput();
});

test("a secret and fifteen Pi dialogs fill the shared request limit", async () => {
  const { client, session, items } = await open();
  await client.client.call("sessions.send", { session, text: "mcp-find-secret" });
  const [secret] = await waitForOpenRequests(client, session);
  expect(secret?.details.kind).toBe("secret");
  await client.client.call("sessions.send", { session, text: "ask-flood", delivery: "steer" });
  await waitForState(client, session, "error");
  const all = await items();
  const requests = all.filter((item) => item.kind === "request");
  expect(requests).toHaveLength(16);
  expect(requests.every((item) => item.outcome === "cancelled")).toBe(true);
  expect(requests.slice(1).every((item) => item.details.kind === "question")).toBe(true);
  expect(all.at(-1)).toMatchObject({
    kind: "turn-end",
    outcome: "failed",
    error: "The agent asked for more than 16 answers at once",
  });
});
