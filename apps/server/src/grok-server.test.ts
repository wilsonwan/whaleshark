import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  begin,
  chooseStartScript,
  lastAgentText,
  rawEntries,
  releaseStartScript,
  sentMethods,
  storedReference,
} from "./acp-server-support.ts";
import { askText, secretCanary } from "./acp-stand-in-scripts.ts";
import {
  home,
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
  waitForAgentItem,
  waitForState,
  type RequestItem,
} from "./test-session-server.ts";
import { AcpOpening } from "./acp-opening.ts";
import { grok } from "./grok.ts";
import { TestClock } from "./test-sessions.ts";

vi.setConfig({ testTimeout: 60000 });
useSessionServers();

test("the start deadline includes its last tick and each opening has its own callback", async () => {
  const clock = new TestClock();
  const ids = new Set<string>();
  for (const elapsed of [30000, 30001]) {
    const opening = new AcpOpening(grok.opening!, clock, "auto");
    expect(opening.id).toMatch(/^[a-f0-9]{48}$/u);
    ids.add(opening.id);
    expect(opening.metadata).toEqual({
      autoMode: false,
      yoloMode: false,
      "x.ai/hooks": { SessionStart: [{ hookCallbackIds: [opening.id] }] },
    });
    const expired = vi.fn();
    opening.begin(30000, expired);
    opening.observe({
      type: "reply",
      sessionId: "s",
      result: { modes: { currentModeId: "default" } },
    });
    clock.advance(elapsed);
    opening.observe({
      type: "notification",
      early: false,
      method: "_x.ai/hooks/event",
      params: {
        hookEventName: "session_start",
        sessionId: "s",
        hookCallbackId: opening.id,
        permissionMode: "default",
      },
    });
    await opening.wait();
    expect(opening.state).toBe(elapsed === 30000 ? "accepted" : "refused");
    expect(expired).toHaveBeenCalledTimes(Number(elapsed > 30000));
    expect(clock.pending).toBe(0);
  }
  expect(ids.size).toBe(2);
});

async function setup(name = "grok") {
  const server = await begin(name);
  const client = await connect();
  const project = await addProject(client);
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
  expect(await turn(client, session, "question-secret")).toBe("done");
  expect(rawEntries(session).join("")).not.toContain(secretCanary);
  expect(sentMethods(session)).not.toContain("session/set_mode");
});

test.each(["auto", "full-access"] as const)(
  "full access survives restart after starting in %s",
  async (mode) => {
    const server = await begin("grok");
    const client = await connect();
    const session = await startSession(client, "grok", await addProject(client), mode);
    expect(await turn(client, session, "mode")).toBe("done");
    const reference = storedReference(session);
    if (mode === "auto") {
      await client.client.call("sessions.setMode", { session, mode: "full-access" });
      expect(await turn(client, session, "env")).toBe("done");
      expect(new Set(agentPids(server, session)).size).toBe(2);
    }
    client.close();
    await stop(server);
    await begin("grok");
    const next = await connect();
    expect(await turn(next, session, "env")).toBe("done");
    expect(lastAgentText(known(await timeline(next, session)))).toContain("--always-approve");
    expect((await entityData(next, "session", session)).mode).toBe("full-access");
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
    expect(lastAgentText(known(await timeline(next, session)))).toContain(
      "agent --no-leader stdio",
    );
    expect((await entityData(next, "session", session)).mode).toBe("auto");
  },
);

test("stopping one process preserves the other approval and an immediate retry opens a fresh process", async () => {
  const { server, client, session, ask, answer, start } = await setup();
  const other = await start();
  await ask("question");
  const [request] = await ask("ask", other);
  expect(agentPids(server, session)[0]).not.toBe(agentPids(server, other)[0]);
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  expect(await waitForOpenRequests(client, other)).toEqual([request]);
  await answer(request, other);
  await waitForState(client, other, "done");
  const reference = storedReference(other);
  expect(reference).toBeTruthy();
  client.close();
  await stop(server);
  await begin("grok");
  const next = await connect();
  chooseStartScript("start-bypassPermissions");
  expect(await turn(next, other, "never")).toBe("error");
  expect(storedReference(other)).toBe(reference);
  chooseStartScript("start-after");
  expect(await turn(next, other, "mode")).toBe("done");
  expect(lastAgentText(known(await timeline(next, other)))).toBe("default");
  expect(sentMethods(other).filter((m) => m === "session/resume")).toHaveLength(2);
});

test("stdout ending withdraws an approval and a question", async () => {
  const { client, session, ask } = await setup();
  await ask("ask-ending eof", session, 2);
  releaseStartScript();
  await waitForState(client, session, "error");
  expect(
    known(await timeline(client, session))
      .filter((i) => i.kind === "request")
      .map((i) => i.outcome),
  ).toEqual(["cancelled", "cancelled"]);
});

test.each(["changed", "finished"])(
  "a %s Grok Build call cannot use a pending approval",
  async (kind) => {
    const { client, session, ask, answer } = await setup();
    const [request] = await ask("ask-stale " + kind);
    await waitForAgentItem(client, session);
    await answer(request);
    await waitForState(client, session, "done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe(askText("cancelled"));
  },
);

test("a verified Grok Build child can ask a question on the parent", async () => {
  const { client, session, ask } = await setup();
  const [item] = await ask("question child");
  expect(item.details.kind).toBe("question");
  await client.client.call("sessions.answer", {
    session,
    request: item.request,
    answer: { kind: "question", answers: null },
  });
  await waitForState(client, session, "done");
  expect(lastAgentText(known(await timeline(client, session)))).toBe('{"action":"decline"}');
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
test("a refused replacement closes and leaves the requested and reported policies in the timeline", async () => {
  const { client, session } = await setup();
  expect(await turn(client, session, "mode")).toBe("done");
  chooseStartScript("start-auto");
  expect(
    await refusal(client.client.call("sessions.setMode", { session, mode: "full-access" })),
  ).toMatchObject({ code: "agent_unavailable" });
  expect(known(await timeline(client, session))).toContainEqual(
    expect.objectContaining({
      kind: "notice",
      text: "Grok Build could not confirm full-access. It reported auto.",
    }),
  );
  expect(sentMethods(session).filter((m) => m === "session/prompt")).toHaveLength(1);
  expect(await turn(client, session, "mode")).toBe("done");
  expect(sentMethods(session).filter((m) => m === "session/resume")).toHaveLength(2);
});

test("a long turn does not spend the replacement opening deadline", async () => {
  const { client, session, ask, answer } = await setup("grok-clock");
  const [request] = await ask("ask");
  chooseStartScript("start-late");
  const changing = client.client
    .call("sessions.setMode", { session, mode: "full-access" })
    .catch((error: unknown) => error);
  const advance = async (ms: number) => {
    writeFileSync(join(home, "advance"), String(ms));
    await client.client.call("ping", {});
  };
  await advance(45000);
  await answer(request);
  await vi.waitFor(() => expect(sentMethods(session)).toContain("session/resume"), {
    timeout: 5000,
  });
  await advance(20000);
  releaseStartScript();
  expect(await changing).toEqual({});
  expect(await turn(client, session, "env")).toBe("done");
  expect(lastAgentText(known(await timeline(client, session)))).toContain("--always-approve");
});
test.each(["answer", "timeout"])(
  "a replacement trust request stays visible until %s",
  async (action) => {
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
    if (action === "answer") {
      await answer(request);
      expect(await changing).toEqual({});
    } else {
      writeFileSync(join(home, "advance"), "30001");
      await client.client.call("ping", {});
      expect(await changing).toMatchObject({ failure: { code: "agent_unavailable" } });
    }
    expect(known(await timeline(client, session))).toContainEqual(
      expect.objectContaining({
        request: request.request,
        outcome: action === "answer" ? "answered" : "cancelled",
      }),
    );
    await vi.waitFor(() => expect(states(client, session).at(-1)).toBe("done"));
    expect(await refusal(answer(request))).toMatchObject({ code: "request_closed" });
  },
);
