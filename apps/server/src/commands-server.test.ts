import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode, skillTextFeature } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { addedCommand, fakeCommands } from "./fake-scripts.ts";
import {
  addProject,
  connect,
  folder,
  home,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import type { ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

describe("sessions.commands on the fake agent", () => {
  useSessionServers("all");

  let server: ServerProcess;
  let project: string;

  beforeAll(async () => {
    server = await start();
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

  test("after a server restart on the same data folder the session is not known until its next turn", async () => {
    let client = await connect();
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "silent")).toBe("done");
    await stop(server);
    server = await start();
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

  test("listing and reading agree on trust and the first local file, including before a session starts", async () => {
    const client = await connect();
    const add = (base: string, name: string, instructions: string) => {
      const at = join(base, ".fake/skills", name);
      mkdirSync(at, { recursive: true });
      const file = join(at, "SKILL.md");
      writeFileSync(file, `\uFEFF---\ndescription: The ${name} one\n---\n${instructions}`);
      return file;
    };
    const original = "Check the names.\nRead the summary.\nList the changes.";
    const file = add(home, "mine", original);
    add(folder, "mine", "The second copy");
    add(folder, "ours", "For the team");
    const skill = (name: string) => ({
      name,
      description: `The ${name} one`,
      hint: null,
      skill: true,
      canInsertText: true,
    });
    const list = async (agent: string, target: { project: string } | { session: string }) =>
      (await client.client.call("skills.list", { agent, target })).skills;
    const session = await startSession(client, "fake", project);
    const read = (name: string) =>
      client.client.call("skills.read", { agent: "fake", target: { session }, name });
    expect(await list("fake", { session })).toEqual([skill("mine"), skill("ours")]);
    expect(await list("nobody", { project })).toEqual([]);
    const older = await connect(undefined, skillTextFeature);
    const params = { agent: "fake", target: { project } };
    const oldList = await older.client.call("skills.list", params);
    expect(oldList.skills.map((row) => row.name)).toEqual(["mine", "ours"]);
    expect(oldList.skills[0]).not.toHaveProperty("canInsertText");
    expect(await refusal(older.client.call("skills.read", { ...params, name: "mine" }))).toEqual(
      expect.objectContaining({ code: errorCode.unsupported }),
    );
    expect(await client.client.call("skills.read", { ...params, name: "ours" })).toEqual({
      text: "For the team",
    });
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    expect(await list("fake", { project })).toEqual([skill("mine")]);
    expect(await refusal(read("ours"))).toMatchObject({ code: errorCode.notFound });
    expect(await read("mine")).toEqual({ text: original });
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    const { text } = await read("mine");
    const message =
      "Please " + text.replace("Read the summary.", "Read the whole report.") + " now";
    expect(await turn(client, session, message)).toBe("done");
    expect(
      known(await timeline(client, session)).find((item) => item.kind === "user"),
    ).toMatchObject({
      text: "Please Check the names.\nRead the whole report.\nList the changes. now",
    });
    expect(await read("mine")).toEqual({ text: original });
    renameSync(file, file + ".aside");
    expect(await read("mine")).toEqual({ text: "The second copy" });
    renameSync(join(folder, ".fake/skills/mine"), join(folder, "aside"));
    expect(await refusal(read("mine"))).toMatchObject({ code: errorCode.notFound });
  });
});
