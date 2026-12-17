import { errorCode } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { addedCommand, fakeCommands } from "./fake-scripts.ts";
import {
  addProject,
  connect,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 90_000 });

describe("sessions.commands on the fake agent", () => {
  useSessionServers("all");

  let project: string;

  beforeAll(async () => {
    await start();
    project = await addProject(await connect());
  });

  test("a session is not known until its agent runs, then has the agent's commands in its order, and a change in a later turn adds one", async () => {
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "fake")?.capabilities).toMatchObject({
      commands: true,
    });
    const session = await startSession(client, "fake", project);
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: [],
      known: false,
    });
    expect(await turn(client, session, "silent")).toBe("done");
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: fakeCommands,
      known: true,
    });
    expect(await turn(client, session, "commands-change")).toBe("done");
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: [...fakeCommands, addedCommand],
      known: true,
    });
  });

  test("/echo hello is answered with hello, and the user's item holds the text as typed", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "/echo hello")).toBe("done");
    const items = known(await timeline(client, session));
    expect(items.find((item) => item.kind === "user")).toMatchObject({ text: "/echo hello" });
    expect(items.find((item) => item.kind === "agent")).toMatchObject({ text: "hello" });
  });

  test("an unknown session is not found", async () => {
    const client = await connect();
    expect(
      await refusal(
        client.client.call("sessions.commands", {
          session: "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b",
        }),
      ),
    ).toMatchObject({ code: errorCode.notFound });
  });
});

describe("sessions.commands across a restart", () => {
  useSessionServers();

  test("after a server restart on the same data folder the session is not known until its next turn", async () => {
    const first = await start();
    let client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "silent")).toBe("done");
    await stop(first);
    await start();
    client = await connect();
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: [],
      known: false,
    });
    expect(await turn(client, session, "silent")).toBe("done");
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: fakeCommands,
      known: true,
    });
  });
});
