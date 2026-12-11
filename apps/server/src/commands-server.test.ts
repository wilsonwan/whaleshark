import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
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
import { shortIdleMs } from "./test-setups.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

const droppedLines = (log: string, session: string) =>
  [...log.matchAll(new RegExp(`^.*Dropped an event of session ${session}: .*$`, "gm"))].map(
    (match) => match[0],
  );

describe("sessions.commands on the fake agent", () => {
  test("a session whose agent has not run has no commands and is not known", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: [],
      known: false,
    });
  });

  test("after a turn it has the three commands, in the agent's order, and is known", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "silent")).toBe("done");
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: fakeCommands,
      known: true,
    });
  });

  test("agents.list shows commands true for the fake", async () => {
    await start();
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "fake")?.capabilities).toMatchObject({
      commands: true,
    });
  });

  test("commands-change gives four commands after the turn", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "silent")).toBe("done");
    expect(await turn(client, session, "commands-change")).toBe("done");
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: [...fakeCommands, addedCommand],
      known: true,
    });
  });

  test("commands-bad keeps 500 commands, drops the bad ones, and logs within the limit and without their text", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "commands-bad")).toBe("done");
    const { commands, known: isKnown } = await client.client.call("sessions.commands", {
      session,
    });
    expect(isKnown).toBe(true);
    expect(commands).toHaveLength(500);
    expect(commands.map(({ name }) => name)).toEqual([
      "same",
      ...Array.from({ length: 499 }, (_, index) => `valid-${index + 1}`),
    ]);
    expect(commands[0]).toMatchObject({ description: null });
    await vi.waitFor(() => expect(droppedLines(server.stderr(), session)).toHaveLength(4), {
      timeout: 10_000,
    });
    const lines = droppedLines(server.stderr(), session);
    expect(lines.length).toBeLessThanOrEqual(10);
    for (const line of lines) expect(line).not.toMatch(/has space|valid-|same|d{10}/u);
  });

  test("the list is returned after the agent's process was closed for idleness", async () => {
    const server = await start("idle");
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "silent")).toBe("done");
    await server.waitForLog(
      new RegExp(`^Closed the agent of session ${session}: it was idle after its turn ended$`, "m"),
      shortIdleMs + 10_000,
    );
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      commands: fakeCommands,
      known: true,
    });
  });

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

  test("/echo hello is answered with hello, and the user's item holds the text as typed", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "/echo hello")).toBe("done");
    const items = known(await timeline(client, session));
    expect(items.find((item) => item.kind === "user")).toMatchObject({ text: "/echo hello" });
    expect(items.find((item) => item.kind === "agent")).toMatchObject({ text: "hello" });
  });

  test("an unknown session is not found", async () => {
    await start();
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

describe("sessions.commands on other agents", () => {
  test("Claude Code, with the stand-in, declares no commands, and sessions.commands is unsupported", async () => {
    await start();
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === claudeCodeId)?.capabilities).toMatchObject({
      commands: false,
    });
    const session = await startSession(client, claudeCodeId);
    expect(await refusal(client.client.call("sessions.commands", { session }))).toMatchObject({
      code: errorCode.unsupported,
    });
  });
});

describe("the lists of many sessions", () => {
  test("201 sessions each report: the lists of 200 are kept, and the one let go is unknown until its agent reports again", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const sessions: string[] = [];
    for (let index = 0; index < 201; index++) {
      const session = await startSession(client, "commander", project);
      expect(await turn(client, session, "go")).toBe("done");
      sessions.push(session);
    }
    const answers = await Promise.all(
      sessions.map((session) => client.client.call("sessions.commands", { session })),
    );
    expect(answers.filter((answer) => answer.known)).toHaveLength(200);
    expect(answers[0]).toEqual({ commands: [], known: false });
    answers.slice(1).forEach((answer, index) => {
      expect(answer.commands).toEqual([
        { name: `for-${sessions[index + 1]}`, description: null, hint: null },
      ]);
    });
    expect(await turn(client, sessions[0] as string, "again")).toBe("done");
    expect(
      await client.client.call("sessions.commands", { session: sessions[0] as string }),
    ).toEqual({
      commands: [{ name: `for-${sessions[0]}`, description: null, hint: null }],
      known: true,
    });
    expect(
      (await client.client.call("sessions.commands", { session: sessions[1] as string })).known,
    ).toBe(false);
  });
});
