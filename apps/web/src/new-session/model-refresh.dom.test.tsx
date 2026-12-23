import { act, screen, waitFor } from "@testing-library/react";
import type { SetupRun } from "@whaleshark/protocol";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { openAgentSettings } from "../agents";
import { showView } from "../history";
import {
  failed,
  noCapabilities,
  ok,
  type Agent,
  type Model,
  type Outcome,
  type SetupEvent,
} from "../sessions";
import { deferred } from "../test/agents";
import { createMockSource, renderApp } from "../test/app";
import { modelRows, openPicker, picker } from "../test/composer-picker";
import { project, session } from "../test/sessions";

type Models = Outcome<readonly Model[]>;

const model = (name: string, provider?: string, isDefault = false): Model => ({
  id: name.toLowerCase(),
  name,
  description: null,
  isDefault,
  levels: [],
  ...(provider && { provider }),
});
const agentNamed = (id: string, name: string): Agent => ({
  id,
  name,
  state: "ready",
  version: "1",
  message: null,
  modes: [{ mode: "ask", enforcedBy: "agent" }],
  capabilities: { ...noCapabilities, models: true },
});
const old = [model("Needle", undefined, true), model("Cone")];
const grown = [...old, model("Bark")];
const names = () => modelRows().map((row) => row.text);
const oldNames = ["Needle Default", "Cone"];

const run: SetupRun = {
  id: crypto.randomUUID(),
  agent: "fir",
  action: "signIn",
  state: "running",
  started: 0,
  ended: null,
  exitCode: null,
  check: null,
};
const ended: SetupRun = { ...run, state: "succeeded", ended: 1, exitCode: 0, check: "ready" };
const signInEnded: SetupEvent = { name: "agents.setupChanged", data: { run: ended } };
const updateEnded: SetupEvent = {
  name: "agents.setupChanged",
  data: { run: { ...ended, action: "install" } },
};
const keyChanged: SetupEvent = { name: "agents.modelsChanged", data: { agent: "fir" } };

beforeEach(() => localStorage.clear());

function app({ inSession = true, models = old as readonly Model[] } = {}) {
  const source = createMockSource(
    {
      projects: [project("p1", "alpha")],
      sessions: inSession ? [session("a", { agent: "fir", state: "done", model: "needle" })] : [],
    },
    { agents: [agentNamed("fir", "Fir"), agentNamed("oak", "Oak")], models: { fir: models } },
  );
  const listeners = new Set<(event: SetupEvent) => void>();
  source.subscribeSetup = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const listed = vi.spyOn(source, "listModels");
  const view = renderApp({ source });
  return {
    ...view,
    source,
    listed,
    tell: (event: SetupEvent) =>
      act(async () => {
        for (const listener of listeners) listener(event);
      }),
  };
}

async function shown() {
  await waitFor(() => expect(picker().getAttribute("aria-label")).toContain("Needle"));
}

describe.each([
  ["a sign-in on another device ends", signInEnded],
  ["an update ends", updateEnded],
  ["a key changes", keyChanged],
])("when %s", (_, event) => {
  test.each([true, false])(
    "an open picker shows the new models and keeps everything else (in a session: %s)",
    async (inSession) => {
      const { user, listed, tell } = app({ inSession });
      act(() => showView(inSession ? { kind: "session", id: "a" } : { kind: "new" }));
      await shown();
      await openPicker(user);
      await user.type(screen.getByRole("searchbox"), "e");
      const row = screen.getByRole("button", { name: "Cone" });
      const list = row.parentElement!.parentElement!;
      list.scrollTop = 7;
      row.focus();
      const reply = deferred<Models>();
      listed.mockReturnValue(reply.promise);
      const before = listed.mock.calls.length;
      await tell(event);
      expect(listed.mock.calls.length).toBe(before + 1);
      expect(names()).toEqual(oldNames);
      expect(screen.queryByText("Loading models…")).toBeNull();
      await act(async () => reply.resolve(ok([...old, model("Leaf")])));
      expect(names()).toEqual([...oldNames, "Leaf"]);
      expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("e");
      expect(document.activeElement).toBe(row);
      expect(list.isConnected).toBe(true);
      expect(list.scrollTop).toBe(7);
      expect(modelRows().find((entry) => entry.chosen)?.text).toBe("Needle Default");
    },
  );

  test("a composer whose picker is closed has them when it opens", async () => {
    const { user, listed, tell } = app();
    act(() => showView({ kind: "session", id: "a" }));
    await shown();
    listed.mockResolvedValue(ok(grown));
    await tell(event);
    listed.mockReturnValue(new Promise(() => {}));
    await openPicker(user);
    expect(names()).toEqual([...oldNames, "Bark"]);
  });
});

test("a run that starts, and one of an agent whose models nobody read, ask for no models", async () => {
  const { listed, tell } = app();
  act(() => showView({ kind: "session", id: "a" }));
  await shown();
  listed.mockClear();
  await tell({ name: "agents.setupChanged", data: { run } });
  await tell({ name: "agents.modelsChanged", data: { agent: "oak" } });
  expect(listed).not.toHaveBeenCalled();
});

test("each opening of the picker asks for a recent list behind the one shown, and one that fails changes nothing", async () => {
  const { user, listed } = app();
  act(() => showView({ kind: "session", id: "a" }));
  await shown();
  listed.mockClear();
  listed.mockResolvedValue(failed("No answer"));
  await openPicker(user);
  await waitFor(() => expect(listed.mock.calls).toEqual([["fir", "recent"]]));
  await act(async () => {});
  expect(names()).toEqual(oldNames);
  expect(screen.queryByText("No answer")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  listed.mockResolvedValue(ok(grown));
  await openPicker(user);
  await waitFor(() => expect(names()).toEqual([...oldNames, "Bark"]));
  expect(listed).toHaveBeenCalledTimes(2);
});

test("an answer that comes after a newer one is left out", async () => {
  const { user, listed, tell } = app();
  act(() => showView({ kind: "session", id: "a" }));
  await shown();
  const late = deferred<Models>();
  listed.mockReturnValueOnce(late.promise);
  await openPicker(user);
  listed.mockResolvedValueOnce(ok(grown));
  await tell(signInEnded);
  await act(async () => late.resolve(ok(old)));
  expect(names()).toEqual([...oldNames, "Bark"]);
});

test("open sections stay open when a sign-in brings more models than open by themselves", async () => {
  const few = [model("Needle", "One", true), model("Cone", "Two")];
  const { user, listed, tell } = app({ models: few });
  act(() => showView({ kind: "session", id: "a" }));
  await shown();
  await openPicker(user);
  expect(names()).toEqual(["Needle Default", "Cone"]);
  const more = Array.from({ length: 20 }, (_, i) => model(`Leaf ${i}`, "Three"));
  listed.mockResolvedValue(ok([...few, ...more]));
  await tell(signInEnded);
  expect(names()).toContain("Cone");
  expect(names()).toContain("Leaf 19");
});

test("a search across the agents asks for recent lists each time it needs them", async () => {
  const { user, listed } = app({ inSession: false });
  act(() => showView({ kind: "new" }));
  await shown();
  const popup = await openPicker(user);
  await user.click(popup.getByRole("button", { name: "Favorite models" }));
  const search = screen.getByRole("searchbox");
  const asked = () => listed.mock.calls.filter(([agent]) => agent === "oak");
  await user.type(search, "l");
  await waitFor(() => expect(asked()).toEqual([["oak", "recent"]]));
  await user.clear(search);
  listed.mockResolvedValue(ok([model("Leaf")]));
  await user.type(search, "l");
  await waitFor(() => expect(names()).toContain("Leaf"));
  expect(asked()).toHaveLength(2);
});

describe("the page of an agent in Settings", () => {
  const rows = () =>
    screen
      .queryAllByRole("switch", { name: /in the picker$/ })
      .map((each) => each.getAttribute("aria-label")!.replace(/^Show | in the picker$/g, ""));

  async function page(models?: readonly Model[]) {
    const all = app({ models });
    act(() => openAgentSettings("fir", undefined));
    await waitFor(() => expect(rows()).toContain("Needle"));
    async function checkAgain() {
      await all.user.click(screen.getByRole("button", { name: "Actions for Fir" }));
      await all.user.click(await screen.findByRole("menuitem", { name: "Check again" }));
    }
    return { ...all, checkAgain };
  }

  test("asks for a recent list when it opens, and Check again for the one of now", async () => {
    const { listed, checkAgain } = await page();
    expect(listed).toHaveBeenCalledWith("fir", "recent");
    listed.mockClear();
    const reply = deferred<Models>();
    listed.mockReturnValue(reply.promise);
    await checkAgain();
    expect(listed).toHaveBeenCalledExactlyOnceWith("fir", "now");
    expect(rows()).toEqual(["Needle", "Cone"]);
    expect(screen.queryByText("Loading models…")).toBeNull();
    await act(async () => reply.resolve(ok(grown)));
    expect(rows()).toEqual(["Needle", "Cone", "Bark"]);
  });

  test("keeps the list when it cannot be read again and says so until it can", async () => {
    const { listed, checkAgain } = await page();
    const note = () => screen.queryByText(/could not be read again/);
    listed.mockResolvedValueOnce(failed("No answer"));
    await checkAgain();
    await waitFor(() => expect(note()).toBeTruthy());
    expect(rows()).toEqual(["Needle", "Cone"]);
    await checkAgain();
    await waitFor(() => expect(note()).toBeNull());
  });

  test("shows the new models when a sign-in ends elsewhere, and folds none that showed", async () => {
    const few = Array.from({ length: 20 }, (_, i) => model(`Leaf ${i}`, "One"));
    const start = [model("Needle", "One", true), ...few];
    const { user, listed, tell } = await page(start);
    const search = screen.getByRole<HTMLInputElement>("searchbox", {
      name: "Search the models of Fir",
    });
    await user.type(search, "leaf");
    const more = Array.from({ length: 40 }, (_, i) => model(`Leaf two ${i}`, "Two"));
    listed.mockResolvedValue(ok([...start, ...more]));
    await tell(signInEnded);
    await waitFor(() => expect(rows()).toHaveLength(60));
    expect(search.isConnected).toBe(true);
    expect(search.value).toBe("leaf");
  });

  test("stays open when the agents cannot be listed after a sign-in ends", async () => {
    const { source, tell } = await page();
    vi.spyOn(source, "listAgents").mockResolvedValue(failed("No answer"));
    await tell(signInEnded);
    expect(rows()).toEqual(["Needle", "Cone"]);
  });
});
