import { trustWhyText, type ProjectTrust } from "@whaleshark/protocol";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { settingsText } from "./fake-scripts.ts";
import {
  agentPids,
  connect,
  directoryChanges,
  entityData,
  firstAgentPid,
  root,
  known,
  start,
  startSession,
  states,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
  isRunning,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

const trustAnswer = (trusted: boolean) => ({ kind: "trust", trusted }) as const;

async function lastAgentText(client: ProtocolClient, session: string): Promise<string> {
  const reply = known(await timeline(client, session))
    .filter((item) => item.kind === "agent")
    .at(-1);
  if (reply?.kind !== "agent") throw new Error("The agent said nothing");
  return reply.text;
}

async function waitForEnd(client: ProtocolClient, session: string, from: number) {
  await vi.waitFor(
    () => {
      const last = states(client, session, from).at(-1);
      expect(last).toBeDefined();
      expect(["working", "needs-you"]).not.toContain(last);
    },
    { timeout: 30_000, interval: 20 },
  );
  return states(client, session, from).at(-1);
}

async function sendUntilAsked(client: ProtocolClient, session: string, text: string) {
  await client.client.call("sessions.send", { session, text });
  const [request] = await waitForOpenRequests(client, session);
  if (request?.details.kind !== "trust") throw new Error("expected a trust request");
  return request;
}

const trustOf = async (client: ProtocolClient, project: string): Promise<ProjectTrust> =>
  (await entityData(client, "project", project)).trust ?? "ask";

let projects = 0;

async function newProject(client: ProtocolClient, trust: ProjectTrust = "ask") {
  const path = join(root, `project-${++projects}`);
  mkdirSync(path);
  writeFileSync(join(path, "AGENTS.md"), "Instructions");
  const { id } = (await client.client.call("projects.add", { path })).project;
  if (trust !== "ask") await client.client.call("projects.setTrust", { project: id, trust });
  return { project: id, path };
}

describe("on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;

  beforeAll(async () => {
    server = await start();
  });

  test("opens at the first send, before any agent starts, and trusting starts the fake and plays the turn", async () => {
    const client = await connect();
    const { project, path } = await newProject(client);
    const session = await startSession(client, "fake", project);
    const from = client.events.length;
    const request = await sendUntilAsked(client, session, "settings");
    expect(request.details).toEqual({ kind: "trust", folder: path, why: trustWhyText });
    await waitForState(client, session, "needs-you", from);
    expect(await trustOf(client, project)).toBe("ask");
    expect(agentPids(server, session)).toEqual([]);
    expect(server.stderr()).not.toContain("Started the agent process");

    expect(
      await client.client.call("sessions.answer", {
        session,
        request: request.request,
        answer: trustAnswer(true),
      }),
    ).toEqual({});
    expect(await waitForEnd(client, session, from)).toBe("done");
    expect(directoryChanges(client, from, [session])).toEqual([
      "session:working",
      "session:needs-you",
      "project:trusted",
      "session:working",
      "session:done",
    ]);
    expect(await trustOf(client, project)).toBe("trusted");
    expect(known(await timeline(client, session)).find((item) => item.kind === "request")).toEqual(
      expect.objectContaining({ outcome: "answered", trusted: true }),
    );
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "full-access", trusted: true }, "full-access"),
    );
    expect(agentPids(server, session)).toHaveLength(1);
  });

  test("a trust set while it is open is stored, the request stays open, and its answer sets the trust again", async () => {
    const client = await connect();
    const { project } = await newProject(client);
    const session = await startSession(client, "fake", project);
    const from = client.events.length;
    const request = await sendUntilAsked(client, session, "settings");
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    expect(await trustOf(client, project)).toBe("trusted");
    expect((await waitForOpenRequests(client, session)).map((item) => item.request)).toEqual([
      request.request,
    ]);
    expect(states(client, session, from).at(-1)).toBe("needs-you");
    expect(agentPids(server, session)).toEqual([]);

    await client.client.call("sessions.answer", {
      session,
      request: request.request,
      answer: trustAnswer(false),
    });
    expect(await waitForEnd(client, session, from)).toBe("done");
    expect(await trustOf(client, project)).toBe("untrusted");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "full-access", trusted: false }, "full-access"),
    );
  });

  test("a project made untrusted closes an idle session's process at once and a working one's when its turn ends, and the next send resumes untrusted", async () => {
    const client = await connect();
    const { project } = await newProject(client, "trusted");
    const idle = await startSession(client, "fake", project);
    const working = await startSession(client, "fake", project);
    expect(await turn(client, idle, "settings")).toBe("done");
    const from = client.events.length;
    await client.client.call("sessions.send", { session: working, text: "slow" });
    await waitForState(client, working, "working", from);
    const idlePid = await firstAgentPid(server, idle);
    const workingPid = await firstAgentPid(server, working);

    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    await waitUntilGone(idlePid);
    await server.waitForLog(
      new RegExp(`Closed the agent of session ${idle}: the trust of its project changed`),
    );
    expect(isRunning(workingPid)).toBe(true);
    expect(server.stderr()).not.toContain(`Closed the agent of session ${working}`);

    await client.client.call("sessions.stop", { session: working });
    await waitUntilGone(workingPid);
    await server.waitForLog(
      new RegExp(`Closed the agent of session ${working}: the trust of its project changed`),
    );
    expect(await turn(client, idle, "settings")).toBe("done");
    expect(await lastAgentText(client, idle)).toBe(
      settingsText({ mode: "full-access", trusted: false }, "full-access"),
    );
    expect(new Set(agentPids(server, idle)).size).toBe(2);
  });

  test("a project added with the default trust untrusted never asks", async () => {
    const client = await connect();
    await client.client.call("settings.update", { defaultProjectTrust: "untrusted" });
    const { project } = await newProject(client);
    expect(await trustOf(client, project)).toBe("untrusted");
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "settings")).toBe("done");
    expect(known(await timeline(client, session)).some((item) => item.kind === "request")).toBe(
      false,
    );
    expect(states(client, session)).not.toContain("needs-you");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "full-access", trusted: false }, "full-access"),
    );
    await client.client.call("settings.update", { defaultProjectTrust: "ask" });
  });
});
