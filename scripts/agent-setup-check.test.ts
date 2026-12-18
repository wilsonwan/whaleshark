import { expect, test, vi } from "vite-plus/test";
import type { Agent } from "../packages/protocol/src/index.ts";
import { chooseSetup } from "./agent-setup-check.ts";

const docs = "https://example.org/install";
const agent: Agent = {
  id: "test",
  name: "Test",
  version: null,
  message: null,
  state: "missing",
  setup: {
    install: { command: "example-install", docs },
    signIn: { command: "example login <provider>", docs, provider: true },
  },
};

const refreshAgent = async () => agent;

test("an install requires the flag, a missing agent, a documented command and explicit confirmation", async () => {
  const ask = vi.fn(async () => "install");
  const show = vi.fn();
  for (const state of ["ready", "unknown", "outdated", "signed-out"] as const)
    expect(await chooseSetup({ ...agent, state }, true, ask, show, refreshAgent)).toBeUndefined();
  expect(await chooseSetup(agent, false, ask, show, refreshAgent)).toBeUndefined();
  expect(
    await chooseSetup(
      { ...agent, setup: { install: { command: null, docs }, signIn: null } },
      true,
      ask,
      show,
      refreshAgent,
    ),
  ).toBeUndefined();
  expect(ask).not.toHaveBeenCalled();
  expect(await chooseSetup(agent, true, async () => "yes", show, refreshAgent)).toBeUndefined();
  expect(await chooseSetup(agent, true, ask, show, refreshAgent)).toEqual({
    agent: "test",
    action: "install",
  });
  expect(show).toHaveBeenCalledWith("Install example-install");
  expect(show).toHaveBeenCalledWith("Sign in with example login <provider>");
  expect(show).toHaveBeenCalledWith(docs);
});

test("sign-in asks for a provider only when needed and waits for confirmation", async () => {
  const ready = { ...agent, state: "ready" as const };
  const show = vi.fn();
  expect(await chooseSetup(ready, false, async () => "no", show, refreshAgent)).toBeUndefined();
  const answers = ["demo", "sign in"];
  expect(await chooseSetup(ready, false, async () => answers.shift()!, show, refreshAgent)).toEqual(
    {
      agent: "test",
      action: "signIn",
      provider: "demo",
    },
  );
  const ask = vi.fn(async () => "sign in");
  expect(
    await chooseSetup(
      {
        ...ready,
        setup: { install: null, signIn: { command: "example login", docs: null, provider: false } },
      },
      false,
      ask,
      show,
      refreshAgent,
    ),
  ).toEqual({ agent: "test", action: "signIn" });
  expect(ask).toHaveBeenCalledTimes(1);
});

test("the confirmed installation needs a fresh missing result for the same command", async () => {
  for (const state of ["ready", "outdated", "signed-out", "unknown", "missing"] as const) {
    const ask = vi.fn(async () => "install");
    const refresh = vi.fn(async () => ({ ...agent, state }));
    const choice = await chooseSetup(agent, true, ask, vi.fn(), refresh);
    expect(ask).toHaveBeenCalledBefore(refresh);
    expect(choice).toEqual(state === "missing" ? { agent: "test", action: "install" } : undefined);
  }
  for (const fresh of [
    undefined,
    { ...agent, setup: undefined },
    { ...agent, id: "other" },
    { ...agent, setup: { install: { command: "different", docs }, signIn: null } },
  ])
    expect(
      await chooseSetup(
        agent,
        true,
        async () => "install",
        vi.fn(),
        async () => fresh,
      ),
    ).toBeUndefined();
});
