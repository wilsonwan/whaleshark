import { expect, test } from "vite-plus/test";
import { type SetupEvent, ok } from "../sessions";
import { sampleAgents } from "../sessions/mock";
import { liveSource, result } from "../test/server";
import { sampleSetup } from "./mock";

test("the server source carries the offers, run UUIDs, refusals and only current events", async () => {
  const { source, fake } = await liveSource();
  const agent = sampleAgents[2]!;
  const list = source.listAgents();
  fake.replyTo("agents.list", result({ agents: [agent] }));
  expect(await list).toEqual(ok([agent]));
  expect(agent.setup).toEqual(sampleSetup);
  const events: SetupEvent[] = [];
  const leave = source.subscribeSetup((event) => events.push(event));
  const params = { agent: agent.id, action: "install" } as const;
  const start = source.setupStart(params);
  expect(fake.requests[0]).toMatchObject({ method: "agents.setupStart", params });
  const run = {
    ...params,
    id: crypto.randomUUID(),
    started: 0,
    state: "running",
    ended: null,
    exitCode: null,
    check: null,
  } as const;
  fake.replyTo("agents.setupStart", result({ run }));
  expect(await start).toEqual(ok(run));
  const output = { run: run.id, text: "line", replace: true } as const;
  for (const connection of [2, 1]) {
    fake.emit({ kind: "event", connection, name: "agents.setupChanged", data: { run } });
    fake.emit({ kind: "event", connection, name: "agents.setupOutput", data: output });
  }
  leave();
  fake.emit({ kind: "event", connection: 1, name: "agents.setupOutput", data: output });
  expect(events).toMatchObject([
    { name: "agents.setupChanged", data: { run } },
    { name: "agents.setupOutput", data: output },
  ]);
  const runs = source.setupRuns();
  fake.replyTo("agents.setupRuns", result({ runs: [run] }));
  expect(await runs).toEqual(ok([run]));
  const send = source.setupInput({ run: run.id, text: "one" });
  const stop = source.setupStop({ run: run.id });
  expect(fake.requests.map((r) => r.params)).toEqual([
    { run: run.id, text: "one" },
    { run: run.id },
  ]);
  fake.replyTo("agents.setupInput", result({}));
  fake.replyTo("agents.setupStop", {
    outcome: "error",
    code: "unsupported",
    message: "Server refusal",
  });
  expect(await send).toEqual(ok(undefined));
  expect(await stop).toEqual({
    ok: false,
    failure: { code: "unsupported", message: "Server refusal" },
  });
});
