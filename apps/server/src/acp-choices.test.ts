import { mkdirSync } from "node:fs";
import { restartAgentFeature } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import * as processes from "./agent-process.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, useSessionServers } from "./test-session-server.ts";

useSessionServers();

async function conversation(mode: string, update?: string) {
  const prompts: string[][] = [];
  const program = vi.spyOn(processes, "spawnAgentProcess").mockImplementation(({ onOutput }) => {
    const sessionId = "ink";
    function option(id: string, ...values: string[]) {
      return {
        id,
        name: id,
        type: "select",
        category: id === "mode" ? "mode" : "agent",
        currentValue: values[0]!,
        options: values.map((value) => ({ value, name: value })),
      };
    }
    const work = option("mode", "auto", "plan", "architect", "ask", "accept-edits");
    const profile = option("profile", "reporter", "poet");
    const dye = option("dye", "red", "gold");
    const config = () => [work, profile, ...(profile.currentValue === "poet" ? [dye] : [])];
    const line = (body: object) => onOutput(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n");
    return {
      started: Promise.resolve(),
      write(text: string, written: processes.AgentWriteCallback) {
        const { id, method, params } = JSON.parse(text) as {
          id: number;
          method: string;
          params: { configId: string; value: string };
        };
        written("written");
        queueMicrotask(() => {
          if (method === "initialize") {
            line({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
          } else if (method === "session/prompt") {
            prompts.push(config().map((item) => item.currentValue));
            if (update && prompts.length === 1) {
              work.currentValue = "auto";
              if (update === "config_option_update") profile.currentValue = "reporter";
              line({
                method: "session/update",
                params: {
                  sessionId,
                  update:
                    update === "current_mode_update"
                      ? { sessionUpdate: update, currentModeId: "auto" }
                      : { sessionUpdate: update, configOptions: config() },
                },
              });
            }
            line({ id, result: { stopReason: "end_turn" } });
          } else {
            if (method === "session/set_config_option")
              config().find((item) => item.id === params.configId)!.currentValue = params.value;
            line({ id, result: { sessionId, configOptions: config() } });
          }
        });
      },
      close: async () => {},
      pauseOutput: vi.fn(),
      resumeOutput: vi.fn(),
    } as unknown as processes.AgentProcess;
  });
  mkdirSync(dataDir);
  const db = memoryDatabase();
  const stop: (() => Promise<void>)[] = [];
  onTestFinished(async () => {
    for (const close of stop) await close();
    program.mockRestore();
    db.close();
  });
  const peer = setupConnection({
    handlers: setupHandlers({
      db,
      home,
      dataDir,
      environment: async () => ({ HOME: home }),
      onStop: (close) => stop.push(close),
    }),
  });
  peer.hello(["acp-offers", "custom-acp", restartAgentFeature]);
  let seq = 0;
  async function call(method: string, params: object) {
    peer.request(++seq, method, params);
    const reply = await peer.reply(seq);
    if (reply.error) throw new Error(reply.error.message);
    return reply.result!;
  }
  const { id: agent } = await call("agents.acp", {
    action: "add",
    command: process.execPath,
    args: [],
    env: {},
    name: "Ink",
  });
  const project = (await call("projects.add", { path: folder })).project as { id: string };
  await call("projects.setTrust", { project: project.id, trust: "trusted" });
  const started = await call("sessions.start", {
    project: project.id,
    agent,
    mode: "auto",
    acpOptions: [
      { id: "mode", value: mode },
      ...(update ? [{ id: "profile", value: "poet" }] : []),
    ],
  });
  const session = (started.session as { id: string }).id;
  return {
    async send() {
      const index = prompts.length;
      await call("sessions.send", { session, text: "describe" });
      await vi.waitFor(() =>
        expect(db.prepare("SELECT state FROM sessions").get()?.state).not.toBe("working"),
      );
      return prompts[index];
    },
    close: () => call("sessions.restartAgent", { session }),
    permit: (permission: string) => call("sessions.setMode", { session, mode: permission }),
    choose: (id: string, value: string) =>
      call("sessions.setModel", {
        session,
        model: null,
        thinkingLevel: null,
        acpOptions: [{ id, value }],
      }),
    options: async () => (await call("agents.acpOffers", { agent, target: { session } })).options,
  };
}

test("an added agent can use architect alongside auto", async () => {
  const chat = await conversation("architect");
  expect(await chat.send()).toEqual(["architect", "reporter"]);
});

test.each(["auto", "plan"])(
  "Permissions can change after the mode %s was chosen, and the next messages are sent",
  async (mode) => {
    const chat = await conversation(mode, mode === "plan" ? "current_mode_update" : undefined);
    expect((await chat.send())?.[0]).toBe(mode);
    await chat.permit("ask");
    expect((await chat.send())?.[0]).toBe("ask");
    expect((await chat.send())?.[0]).toBe("ask");
  },
);

test("a permission picked as the agent's mode is refused by name and nothing is lost", async () => {
  const chat = await conversation("ask");
  expect((await chat.send())?.[0]).toBe("auto");
  await expect(chat.choose("mode", "accept-edits")).rejects.toThrow(
    "Choose accept-edits in Permissions.",
  );
  expect((await chat.send())?.[0]).toBe("auto");
  await chat.choose("mode", "architect");
  expect((await chat.send())?.[0]).toBe("architect");
});

test.each(["current_mode_update", "config_option_update"])(
  "a %s survives the next message and reopening",
  async (update) => {
    const chat = await conversation("plan", update);
    expect(await chat.send()).toEqual(["plan", "poet", "red"]);
    const expected =
      update === "current_mode_update" ? ["auto", "poet", "red"] : ["auto", "reporter"];
    expect(await chat.send()).toEqual(expected);
    await chat.close();
    expect(await chat.send()).toEqual(expected);
  },
);

test("a choice made after close replaces the last report", async () => {
  const chat = await conversation("auto");
  expect(await chat.send()).toEqual(["auto", "reporter"]);
  await chat.close();
  await chat.choose("profile", "poet");
  const options = await chat.options();
  expect(options).toContainEqual(expect.objectContaining({ id: "profile", currentValue: "poet" }));
  expect(options).toContainEqual(expect.objectContaining({ id: "dye", currentValue: "red" }));
  await chat.choose("dye", "gold");
  expect(await chat.send()).toEqual(["auto", "poet", "gold"]);
});

test("a dependent option can be changed and kept through another choice", async () => {
  const chat = await conversation("auto");
  await chat.send();
  await chat.choose("profile", "poet");
  expect(await chat.options()).toContainEqual(
    expect.objectContaining({ id: "dye", currentValue: "red" }),
  );
  await chat.choose("dye", "gold");
  await expect(chat.choose("dye", "gone")).rejects.toThrow(/dye/);
  await chat.choose("mode", "plan");
  await chat.choose("profile", "poet");
  await chat.close();
  expect(await chat.send()).toEqual(["plan", "poet", "gold"]);
});

test("a profile update also retires its dependent choice", async () => {
  const chat = await conversation("plan", "config_option_update");
  await chat.choose("dye", "gold");
  expect(await chat.send()).toEqual(["plan", "poet", "gold"]);
  expect(await chat.send()).toEqual(["auto", "reporter"]);
  await chat.close();
  expect(await chat.send()).toEqual(["auto", "reporter"]);
});
