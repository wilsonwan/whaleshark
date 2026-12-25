import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  begin,
  chooseStartScript,
  lastAgentText,
  rawEntries,
  releaseStartScript,
  sentMethods,
  storedReference,
} from "./acp-server-support.ts";
import { askText } from "./acp-stand-in-scripts.ts";
import {
  folder,
  entityData,
  addProject,
  agentPids,
  connect,
  known,
  refusal,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
  type RequestItem,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60000 });
useSessionServers("all");

afterEach(() => {
  rmSync(join(folder, "stand-in-script"), { force: true });
  rmSync(join(folder, "release"), { force: true });
});

interface Running {
  readonly name: string;
  readonly server: ServerProcess;
  readonly client: ProtocolClient;
}

let running: Running | undefined;
let sharedProject: string | undefined;

async function serverFor(name: string): Promise<Running> {
  if (running?.name !== name) {
    if (running) await stop(running.server);
    running = { name, server: await begin(name), client: await connect() };
  }
  return running;
}

async function setup(name = "grok") {
  const { server, client } = await serverFor(name);
  sharedProject ??= await addProject(client);
  const project = sharedProject;
  const start = () => startSession(client, "grok", project, "auto");
  const session = await start();
  const ask = async (text: string, id = session, count = 1) => {
    await client.client.call("sessions.send", { session: id, text });
    return waitForOpenRequests(client, id, count);
  };
  const answer = async (item: RequestItem, id = session) => {
    if (item.details.kind !== "approval") throw new Error("Missing approval");
    expect(item.details.choices.map((c) => c.allows)).toEqual([true, false]);
    await client.client.call("sessions.answer", {
      session: id,
      request: item.request,
      answer: { kind: "approval", choice: item.details.choices[0]!.id },
    });
  };
  return { server, client, project, start, session, ask, answer };
}

test("auto and full access are available, trust waits at opening and in the turn, lasting grants are cancelled", async () => {
  const { client, project, session, ask, answer } = await setup();
  for (const mode of ["ask", "accept-edits"] as const) {
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: "grok", mode })),
    ).toMatchObject({ code: "mode_unavailable" });
  }
  chooseStartScript("trust-ask");
  const [first] = await ask("trust-ask");
  expect(sentMethods(session)).toEqual(["initialize", "session/new"]);
  await answer(first);
  const [second] = await waitForOpenRequests(client, session);
  await answer(second);
  await waitForState(client, session, "done");
  expect(await turn(client, session, "ask-always-only")).toBe("done");
  expect(lastAgentText(known(await timeline(client, session)))).toBe(askText("cancelled"));
  expect(sentMethods(session)).not.toContain("session/set_mode");
});

test("a mode change waits for the turn, replaces the process and rejects another pending change", async () => {
  const { client, session, server, ask, answer } = await setup();
  const [request] = await ask("ask");
  const reference = storedReference(session);
  const change = (mode: "auto" | "full-access") =>
    client.client.call("sessions.setMode", { session, mode });
  const pending = change("full-access");
  expect(await refusal(change("auto"))).toMatchObject({ code: "session_busy" });
  expect(agentPids(server, session)).toHaveLength(1);
  chooseStartScript("start-late");
  await answer(request);
  await vi.waitFor(() => expect(sentMethods(session)).toContain("session/resume"), {
    timeout: 5000,
  });
  expect(await refusal(change("auto"))).toMatchObject({ code: "session_busy" });
  releaseStartScript();
  await pending;
  expect(await turn(client, session, "env")).toBe("done");
  expect(lastAgentText(known(await timeline(client, session)))).toContain(
    "agent --always-approve --no-leader stdio",
  );
  chooseStartScript("start-auto");
  await change("auto");
  expect(await turn(client, session, "env")).toBe("done");
  expect(lastAgentText(known(await timeline(client, session)))).toContain(
    "agent --no-leader stdio",
  );
  expect(storedReference(session)).toBe(reference);
  expect(new Set(agentPids(server, session)).size).toBe(3);
});

test("full access chosen after starting in auto survives a restart", async () => {
  const { server, client, session } = await setup();
  const grant = async (connection: ProtocolClient) => {
    expect(await turn(connection, session, "mcp-servers")).toBe("done");
    const report = JSON.parse(lastAgentText(known(await timeline(connection, session)))) as {
      digest: string;
    };
    expect(report).toMatchObject({
      count: 1,
      names: [expect.stringMatching(/^whaleshark[0-9a-f]{20}$/u)],
    });
    expect(await turn(connection, session, "mcp-message")).toBe("done");
    expect(known(await timeline(connection, session))).toContainEqual(
      expect.objectContaining({ kind: "notice", text: "ACP message" }),
    );
    return report.digest;
  };
  expect(await turn(client, session, "mode")).toBe("done");
  const first = await grant(client);
  const reference = storedReference(session);
  await client.client.call("sessions.setMode", { session, mode: "full-access" });
  const second = await grant(client);
  expect(await turn(client, session, "env")).toBe("done");
  expect(new Set(agentPids(server, session)).size).toBe(2);
  client.close();
  await stop(server);
  running = undefined;
  const { client: next } = await serverFor("grok");
  expect(await turn(next, session, "env")).toBe("done");
  expect(lastAgentText(known(await timeline(next, session)))).toContain("--always-approve");
  expect((await entityData(next, "session", session)).mode).toBe("full-access");
  expect(new Set([first, second, await grant(next)]).size).toBe(3);
  expect(storedReference(session)).toBe(reference);
  expect(rawEntries(session).join("")).toContain('"permissionMode":"default","source":"load"');
  const from = next.events.length;
  await next.client.call("sessions.send", { session, text: "ask" });
  const [request] = await waitForOpenRequests(next, session);
  if (request.details.kind !== "approval") throw new Error("Missing approval");
  const deny = request.details.choices.find((choice) => !choice.allows)!;
  await next.client.call("sessions.answer", {
    session,
    request: request.request,
    answer: { kind: "approval", choice: deny.id },
  });
  await waitForState(next, session, "done", from);
  expect(lastAgentText(known(await timeline(next, session)))).toBe(askText("reject_once"));
  await next.client.call("sessions.setMode", { session, mode: "auto" });
  expect(await turn(next, session, "env")).toBe("done");
  expect(lastAgentText(known(await timeline(next, session)))).toContain("agent --no-leader stdio");
  expect((await entityData(next, "session", session)).mode).toBe("auto");
});

test("a replacement trust request stays visible until a person answers it", async () => {
  const { client, session, answer } = await setup("grok-clock");
  await client.client.call("sessions.setMode", { session, mode: "full-access" });
  expect(await turn(client, session, "mode")).toBe("done");
  chooseStartScript("start-auto-trust");
  const changing = client.client
    .call("sessions.setMode", { session, mode: "auto" })
    .catch((error: unknown) => error);
  const [request] = await waitForOpenRequests(client, session, 1, 4000);
  expect(request.details).toMatchObject({ kind: "approval" });
  expect(states(client, session).at(-1)).toBe("needs-you");
  await answer(request);
  expect(await changing).toEqual({});
  expect(known(await timeline(client, session))).toContainEqual(
    expect.objectContaining({
      request: request.request,
      outcome: "answered",
    }),
  );
  await vi.waitFor(() => expect(states(client, session).at(-1)).toBe("done"));
  expect(await refusal(answer(request))).toMatchObject({ code: "request_closed" });
});
