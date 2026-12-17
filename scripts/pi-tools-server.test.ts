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

test("untrusted Pi sessions keep the tools token private through grants, resume, loaded tools, dialogs and output", async () => {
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

  const itemsOf = async (id: string) => known(await timeline(client, id));
  const secretSession = await startSession(client, "pi", project);
  await client.client.call("timeline.subscribe", { session: secretSession });
  await client.client.call("sessions.send", { session: secretSession, text: "mcp-find-secret" });
  const [secretRequest] = await waitForOpenRequests(client, secretSession);
  expect(secretRequest?.details).toMatchObject({ kind: "secret", label: "check" });
  const value = randomBytes(24).toString("hex");
  await client.client.call("sessions.answer", {
    session: secretSession,
    request: secretRequest!.request,
    answer: { kind: "secret", value },
  });
  await waitForState(client, secretSession, "done");
  expect((await itemsOf(secretSession)).at(-1)).toMatchObject({ text: digest(value) });
  expect((await itemsOf(secretSession)).filter((i) => i.kind === "tool")).toMatchObject([
    { tool: { name: "mcp__whaleshark__find_tools" } },
    { tool: { name: "mcp__whaleshark__ask_for_secret", output: "[secret]" } },
  ]);

  const echo = await startSession(client, "pi", project);
  await client.client.call("timeline.subscribe", { session: echo });
  const stored = readdirSync(join(home, "pi-sessions")).length;
  expect(await turn(client, echo, "mcp-echo")).toBe("done");
  await grant(echo);
  expect((await itemsOf(echo)).slice(-3)).toMatchObject([
    { tool: { input: '{"[secret]":"[secret]"}', output: "[secret]" } },
    { kind: "agent", text: "part [secret]." },
    { kind: "thinking", text: "part [secret]." },
  ]);
  expect(readdirSync(join(home, "pi-sessions"))).toHaveLength(stored + 1);

  const dialog = await startSession(client, "pi", project);
  await client.client.call("timeline.subscribe", { session: dialog });
  await client.client.call("sessions.send", { session: dialog, text: "mcp-dialog" });
  const [question] = await waitForOpenRequests(client, dialog);
  await grant(dialog);
  await privateOutput(value);
  expect(question?.details).toMatchObject({
    kind: "question",
    questions: [{ text: "Pick [secret]", options: [{ label: "Option [secret]" }] }],
  });
});
