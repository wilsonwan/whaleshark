import type { Answer } from "@whaleshark/protocol";
import { beforeAll, expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import {
  addProject,
  connect,
  known,
  refusal,
  start,
  startSession,
  timeline,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers("all");

let project: string;

beforeAll(async () => {
  await start();
  project = await addProject(await connect());
});

const instead = "Use the packages we have";

async function asked(agent: string, script: string) {
  const client = await connect();
  const session = await startSession(client, agent, project, "ask");
  await client.client.call("sessions.send", { session, text: script });
  const [request] = await waitForOpenRequests(client, session);
  const answer = (given: Answer) => ({ session, request: request!.request, answer: given });
  const items = async () => known(await timeline(client, session));
  return { client, session, request: request!, answer, items };
}

test("the request asks in one sentence what its command does", async () => {
  const { request } = await asked("fake", "approval");
  expect(request.details).toMatchObject({ asks: "Install the packages of this project?" });
});

test("an agent that takes no reason gets the words as the next message, after the refusal", async () => {
  const { client, session, answer, items } = await asked("fake", "approval");
  await client.client.call(
    "sessions.answer",
    answer({ kind: "approval", choice: "deny", instead }),
  );
  await vi.waitFor(async () => {
    const all = await items();
    const request = all.findIndex((item) => item.kind === "request");
    const message = all.findIndex((item) => item.kind === "user" && item.text === instead);
    expect(all[request]).toMatchObject({ outcome: "answered", choice: { allows: false } });
    expect(all[request]).not.toHaveProperty("instead");
    expect(message).toBeGreaterThan(request);
  });
  await waitForState(client, session, "done");
});

test("Claude Code gets the words as the reason, and the request keeps them", async () => {
  const { client, session, answer, items } = await asked(claudeCodeId, "subagent-ask");
  await client.client.call(
    "sessions.answer",
    answer({ kind: "approval", choice: "deny", instead }),
  );
  await waitForState(client, session, "done");
  const all = await items();
  expect(all.filter((item) => item.kind === "user")).toHaveLength(1);
  expect(all.find((item) => item.kind === "request")).toMatchObject({
    outcome: "answered",
    choice: { allows: false },
    instead,
  });
});

test("words beside an answer that allows are refused, and the request stays open", async () => {
  const { client, session, request, answer } = await asked("fake", "approval");
  expect(
    await refusal(
      client.client.call("sessions.answer", answer({ kind: "approval", choice: "once", instead })),
    ),
  ).toMatchObject({ code: "invalid_params" });
  expect(await waitForOpenRequests(client, session)).toEqual([request]);
});
