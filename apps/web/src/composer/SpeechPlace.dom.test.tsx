import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockDictationSource } from "../dictation/mock-source";
import { chooseSpeechMachine, chooseSpeechUse } from "../dictation/place";
import { createWorkspace } from "../machines/workspace";
import { openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";

const remote = "000000000001";
const id = remote + "/s05";
const bar = () => screen.getByRole("region", { name: "Dictation" });
const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

function voice(engines = true) {
  return createMockDictationSource({
    ticker: () => () => {},
    engines,
    microphone: {
      start: async () => async () => {},
      inputs: async () => [],
      watchInputs: () => () => {},
    },
  });
}

async function start() {
  const workspace = createWorkspace({});
  renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  const here = voice();
  const there = voice();
  workspace.tools.get("local")!.dictation = here;
  workspace.tools.get(remote)!.dictation = there;
  const session = workspace.source.getState()!.sessions.find((item) => item.id === id)!;
  return { workspace, here, there, session };
}

test("without a choice, a session elsewhere is dictated on this computer with its project's terms", async () => {
  const { here, there, session } = await start();
  await there.addTerm({ project: "whaleshark", term: "pytest", heardAs: ["pie test"] });
  const begin = vi.spyOn(here, "begin");
  const away = vi.spyOn(there, "begin");
  await openSession(id);
  await click("Dictate");
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  expect(begin.mock.calls[0]?.[1]).toEqual({
    agent: session.agent,
    engine: "local",
    terms: [{ term: "pytest", heardAs: ["pie test"] }],
  });
  expect(away).not.toHaveBeenCalled();
  expect(bar().textContent).toContain("workstation");
});

test("a chosen cloud provider goes with its connection, never the session's", async () => {
  const { here, there } = await start();
  await there.consent({ provider: "groq", given: true });
  await there.setKey({ provider: "groq", key: "dummy" });
  chooseSpeechMachine(remote);
  chooseSpeechUse(remote, { cloud: true, provider: "groq" });
  const begin = vi.spyOn(there, "begin");
  const local = vi.spyOn(here, "begin");
  await openSession("local/s01");
  await click("Dictate");
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  expect(begin.mock.calls[0]?.[1]).toMatchObject({ engine: "groq" });
  expect(begin.mock.calls[0]?.[1]).not.toHaveProperty("project");
  expect(local).not.toHaveBeenCalled();
  expect(bar().textContent).toContain("Groq (cloud)");
});

test("a chosen connection that is not connected is named, with a way to connect or choose another", async () => {
  const { workspace, here, there } = await start();
  chooseSpeechMachine(remote);
  act(() => there.setUnavailable("not-connected"));
  const retry = vi.spyOn(workspace.store.desktop, "retry");
  const begin = vi.spyOn(here, "begin");
  await openSession("local/s01");
  await click("Dictate");
  expect(bar().textContent).toContain("Dictation runs on build-linux, which is not connected.");
  expect(begin).not.toHaveBeenCalled();
  await click("Connect");
  expect(retry).toHaveBeenCalledExactlyOnceWith(remote);
  await click("Choose another");
  expect(await screen.findByRole("dialog", { name: "Dictation" })).toBeTruthy();
});

test("an older server is used only for its own sessions, as before", async () => {
  const { workspace, here } = await start();
  const old = voice(false);
  workspace.tools.get(remote)!.dictation = old;
  chooseSpeechMachine(remote);
  const begin = vi.spyOn(old, "begin");
  await openSession(id);
  await click("Dictate");
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  expect(begin.mock.calls[0]?.[1]).not.toHaveProperty("engine");
  const local = vi.spyOn(here, "begin");
  await click("Cancel");
  await openSession("local/s01");
  await click("Dictate");
  expect(bar().textContent).toContain("Update the server on build-linux");
  expect(local).not.toHaveBeenCalled();
});

test("Cloud chosen where no provider is ready keeps the local model of that connection", async () => {
  const { here } = await start();
  chooseSpeechUse("local", { cloud: true, provider: "openai" });
  await here.setKey({ provider: "openai", key: "dummy" });
  const begin = vi.spyOn(here, "begin");
  await openSession("local/s01");
  await click("Dictate");
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  expect(begin.mock.calls[0]?.[1]).toMatchObject({ engine: "local" });
  await click("Cancel");
  await here.consent({ provider: "openai", given: true });
  await click("Dictate");
  await waitFor(() => expect(begin).toHaveBeenCalledTimes(2));
  expect(begin.mock.calls[1]?.[1]).toMatchObject({ engine: "openai" });
});
