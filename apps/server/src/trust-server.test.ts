import { errorCode, type ProjectTrust } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { settingsText } from "./fake-scripts.ts";
import { trustWhyText } from "./sessions.ts";
import {
  addProject,
  agentPids,
  connect,
  directoryChanges,
  entityData,
  folder,
  known,
  refusal,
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
import { withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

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

/** Sends a message to a session of an undecided project and waits for its trust request. */
async function sendUntilAsked(client: ProtocolClient, session: string, text: string) {
  await client.client.call("sessions.send", { session, text });
  const [request] = await waitForOpenRequests(client, session);
  if (request?.details.kind !== "trust") throw new Error("expected a trust request");
  return request;
}

const trustOf = async (client: ProtocolClient, project: string): Promise<ProjectTrust> =>
  (await entityData(client, "project", project)).trust ?? "ask";

describe("the trust request", () => {
  test("opens at the first send, before any agent starts, and trusting starts the fake and plays the turn", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, "fake", project);
    const from = client.events.length;
    const request = await sendUntilAsked(client, session, "settings");
    expect(request.details).toEqual({ kind: "trust", folder, why: trustWhyText });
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

  test("not trusting makes the project untrusted, and the fake starts untrusted", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, "fake", project);
    const from = client.events.length;
    const request = await sendUntilAsked(client, session, "settings");
    await client.client.call("sessions.answer", {
      session,
      request: request.request,
      answer: trustAnswer(false),
    });
    expect(await waitForEnd(client, session, from)).toBe("done");
    expect(await trustOf(client, project)).toBe("untrusted");
    expect(known(await timeline(client, session)).find((item) => item.kind === "request")).toEqual(
      expect.objectContaining({ outcome: "answered", trusted: false }),
    );
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "full-access", trusted: false }, "full-access"),
    );
  });

  test("two sessions of one ask project both ask, one answer closes both, and both turns go on", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const one = await startSession(client, "fake", project);
    const two = await startSession(client, "fake", project);
    const from = client.events.length;
    const first = await sendUntilAsked(client, one, "settings");
    const second = await sendUntilAsked(client, two, "settings");
    expect(first.request).not.toBe(second.request);
    expect(agentPids(server, one)).toEqual([]);
    expect(agentPids(server, two)).toEqual([]);

    await client.client.call("sessions.answer", {
      session: one,
      request: first.request,
      answer: trustAnswer(true),
    });
    expect(await waitForEnd(client, one, from)).toBe("done");
    expect(await waitForEnd(client, two, from)).toBe("done");
    for (const session of [one, two]) {
      expect(
        known(await timeline(client, session)).find((item) => item.kind === "request"),
      ).toEqual(expect.objectContaining({ outcome: "answered", trusted: true }));
      expect(await lastAgentText(client, session)).toBe(
        settingsText({ mode: "full-access", trusted: true }, "full-access"),
      );
    }
    expect(
      directoryChanges(client, from).filter((change) => change.startsWith("project:")),
    ).toEqual(["project:trusted"]);
    expect(
      await refusal(
        client.client.call("sessions.answer", {
          session: two,
          request: second.request,
          answer: trustAnswer(false),
        }),
      ),
    ).toMatchObject({ code: errorCode.requestClosed });
    expect(await trustOf(client, project)).toBe("trusted");
  });

  test("a stop while it is open cancels it, the project stays ask, and the next send asks again", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, "fake", project);
    const first = await sendUntilAsked(client, session, "settings");
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(items.find((item) => item.kind === "request")).toMatchObject({ outcome: "cancelled" });
    expect(items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
    expect(await trustOf(client, project)).toBe("ask");
    expect(agentPids(server, session)).toEqual([]);
    expect(
      await refusal(
        client.client.call("sessions.answer", {
          session,
          request: first.request,
          answer: trustAnswer(true),
        }),
      ),
    ).toMatchObject({ code: errorCode.requestClosed });

    const second = await sendUntilAsked(client, session, "settings");
    expect(second.request).not.toBe(first.request);
    expect(await trustOf(client, project)).toBe("ask");
    expect(agentPids(server, session)).toEqual([]);
  });

  test("a server killed while it is open: at the next start it is cancelled, and the project stays ask", async () => {
    const first = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, "fake", project);
    const request = await sendUntilAsked(client, session, "settings");
    first.child.kill("SIGKILL");
    await withTimeout(first.exited, 10_000, "the server to exit");

    const next = await start();
    const later = await connect();
    const items = known(await timeline(later, session));
    expect(items.find((item) => item.kind === "request")).toMatchObject({
      request: request.request,
      outcome: "cancelled",
    });
    expect(items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(await trustOf(later, project)).toBe("ask");
    expect(await entityData(later, "session", session)).toMatchObject({
      state: "stopped",
      request: null,
    });
    expect(next.stderr()).toContain(
      `Closed the trust ${request.request} in session ${session} as cancelled`,
    );
    expect(agentPids(next, session)).toEqual([]);
  });

  test("a trust set while it is open is stored, the request stays open, and its answer sets the trust again", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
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

  test("a project added with the default trust untrusted never asks", async () => {
    await start();
    const client = await connect();
    await client.client.call("settings.update", { defaultProjectTrust: "untrusted" });
    const project = await addProject(client, "ask");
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
  });
});

describe("a trust that changes under open agents", () => {
  test("untrusted while a session is idle with its process open closes the process, and the next send resumes untrusted", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "settings")).toBe("done");
    const [pid] = agentPids(server, session);
    expect(isRunning(pid as number)).toBe(true);

    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    await waitUntilGone(pid as number);
    expect(server.stderr()).toContain(
      `Closed the agent of session ${session}: the trust of its project changed`,
    );
    expect(await turn(client, session, "settings")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "full-access", trusted: false }, "full-access"),
    );
    expect(new Set(agentPids(server, session)).size).toBe(2);
  });

  test("while another session is working, its process closes when the turn ends", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client);
    const idle = await startSession(client, "fake", project);
    const working = await startSession(client, "fake", project);
    expect(await turn(client, idle, "silent")).toBe("done");
    const from = client.events.length;
    await client.client.call("sessions.send", { session: working, text: "slow" });
    await waitForState(client, working, "working", from);
    const [idlePid] = agentPids(server, idle);
    const [workingPid] = agentPids(server, working);

    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    await waitUntilGone(idlePid as number);
    expect(isRunning(workingPid as number)).toBe(true);
    expect(server.stderr()).not.toContain(`Closed the agent of session ${working}`);

    await client.client.call("sessions.stop", { session: working });
    await waitUntilGone(workingPid as number);
    expect(server.stderr()).toContain(
      `Closed the agent of session ${working}: the trust of its project changed`,
    );
  });

  test("the same trust again changes nothing and closes nothing", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "silent")).toBe("done");
    const [pid] = agentPids(server, session);
    const from = client.events.length;
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    expect(directoryChanges(client, from)).toEqual([]);
    expect(isRunning(pid as number)).toBe(true);
  });
});
