import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  awaySessionId,
  errorCode,
  missionLimits,
  missionMovesFeature,
  missionNamesFeature,
  type Params,
} from "@whaleshark/protocol";
import { sessionDraft } from "../composer";
import { createMachinesStore } from "../machines";
import { loadMergedSource, MissionError, showSession, type Session } from "../sessions";
import { goBack, renderApp, sampleAgents } from "../test/app";
import { machinesConnected } from "../test/connections";
import { fakeTurn } from "../test/fake-turn";
import { useFastClock } from "../test/fast-clock";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { busyFriends, missionId } from "../test/missions";
import {
  button,
  chatBox,
  entries,
  entry,
  failure,
  failures,
  featuresOf,
  focused,
  held,
  idOf,
  isOff,
  listPlace,
  menuOpened,
  openProject,
  pane,
  reply,
  sourceOf,
  threadPlace,
  view,
} from "../test/project-threads";
import { createMockSource, needing, session } from "../test/sessions";
import { questionRequest } from "../test/requests";

beforeEach(useFastClock);

const now = Date.now();
const minute = 60_000;
const own = (id: string, title: string, age: number, fields: Partial<Session> = {}) =>
  session(id, { title, lastActivity: now - age * minute, ...(fields as object) });

type Source = ReturnType<typeof createMockSource>;

function sample(change: (all: ReturnType<typeof busyFriends>) => void = () => {}) {
  return sourceOf((all) => {
    all.sample.sessions = [
      ...all.sample.sessions.filter(({ id }) => id !== "mine"),
      own("first", "Order the badges", 5),
      own("mine", "Tidy the settings page", 10),
      own("last", "Write the invitation", 20),
    ];
    change(all);
  });
}

async function withOthers(source: Source, others: { title: string; paused?: boolean }[]) {
  const agent = { agent: "sample-ready", model: null, thinkingLevel: null };
  for (const { title, paused } of others) {
    vi.advanceTimersByTime(1000);
    const { mission } = await source.missions!.call("missions.create", {
      title,
      icon: "",
      coordinator: agent,
      worker: agent,
    });
    if (paused) await source.missions!.call("missions.pause", { id: mission.id, paused });
  }
}

const inSidebar = (title: string) =>
  [...document.querySelectorAll<HTMLElement>("button[data-row-id]")].find((line) =>
    line.textContent.includes(title),
  ) ?? null;
const label = "Move into a project…";
const search = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Search or make a project" });
const popover = () => screen.getByRole("dialog", { name: "Move into a project" });
const question = () => screen.getByRole("dialog", { name: /^(Move|Lower)/ });
const inQuestion = (name: string) => within(question()).getByRole("button", { name });
const choices = () =>
  within(popover())
    .queryAllByRole("button")
    .map((one) => one.textContent);

async function openRowMenu(title: string) {
  const line = inSidebar(title)!;
  act(() => line.focus());
  fireEvent.contextMenu(line);
  await menuOpened();
}

async function openList(user: ReturnType<typeof renderApp>["user"], title: string) {
  await openRowMenu(title);
  await user.click(entry(label));
  await waitFor(() => expect(focused()).toBe(search()));
}

function watchFocus() {
  const seen: Element[] = [];
  const note = ({ target }: Event) => seen.push(target as Element);
  document.addEventListener("focusin", note);
  return { seen, stop: () => document.removeEventListener("focusin", note) };
}

const intercept = (
  source: Source,
  method: "missions.addSession" | "missions.create" | "missions.takeOut" | "missions.threads",
  answer: (params: never, go: () => Promise<unknown>) => unknown,
) => {
  const missions = source.missions!;
  const { call } = missions;
  return vi.spyOn(missions, "call").mockImplementation(((name: never, params: never) => {
    const go = () => call.call(missions, name, params) as Promise<unknown>;
    return name === method ? answer(params, go) : go();
  }) as typeof call);
};

const movedInto = (name: string) => ({ ...listPlace, thread: `thread-of-${name}` });

describe("moving a session into a project", () => {
  test("the two move commands are together and only projects on the session’s computer appear", async () => {
    const machines = fakeMachines([
      localSummary(),
      sshSummary(forgeId, "Forge", undefined, { serverId: "22222222-0000-4000-8000-000000000000" }),
    ]);
    const store = createMachinesStore(machines.part);
    const here = sample();
    const there = sample(({ sample, mission }) => {
      mission.mission.title = "Garden plans";
      sample.sessions.find(({ id }) => id === "mine")!.title = "Choose the plants";
    });
    const { mergedSource } = await loadMergedSource();
    const source = mergedSource(store, (row) => (row.id === forgeId ? there : here));
    const stop = store.start();
    onTestFinished(() => {
      stop();
      source.close();
    });
    const { user } = renderApp({ source: source.root });
    await machinesConnected(source.root, 2);
    await openRowMenu("Choose the plants");
    const commands = entries();
    expect(commands[commands.indexOf(label) + 1]).toBe("Move to another computer…");
    await user.click(entry(label));
    await waitFor(() => expect(focused()).toBe(search()));
    expect(choices()).toEqual(["Garden plans"]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(focused()).toBe(inQuestion("Move session")));
    const move = vi.spyOn(there.missions!, "call");
    await user.keyboard("{Enter}");
    expect(move).toHaveBeenCalledWith("missions.addSession", { id: missionId, session: "mine" });
    await waitFor(() => expect(view()).toEqual({ ...movedInto("mine"), machine: forgeId }));
    await waitFor(async () => expect(focused()).toBe(await reply()));
    expect(here.getState()!.sessions.find(({ id }) => id === "mine")!.mission).toBeUndefined();
    expect(there.getState()!.sessions.find(({ id }) => id === "mine")!.mission?.id).toBe(missionId);
  });

  test("from its row: the project opens with the thread, and nothing takes the focus from it", async () => {
    const source = sample();
    const { user } = renderApp({ source });
    act(() => sessionDraft(source, "mine").update({ text: "Not sent yet" }));
    await openList(user, "Tidy the settings page");
    expect(choices()).toEqual(["First release for friends"]);
    await user.click(within(popover()).getByRole("button", { name: "First release for friends" }));
    await waitFor(() => expect(focused()).toBe(inQuestion("Move session")));
    expect(question().textContent).toContain(
      "Move “Tidy the settings page” into “First release for friends”?",
    );
    expect(source.getState()!.sessions.find(({ id }) => id === "mine")!.mission).toBeUndefined();
    const { seen, stop } = watchFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(view()).toEqual(movedInto("mine")));
    const box = await reply();
    await waitFor(() => expect(focused()).toBe(box));
    await act(() => fakeTurn(1000));
    stop();
    expect(focused()).toBe(box);
    expect(seen).toEqual([box]);
    expect(box.value).toBe("Not sent yet");
    expect(inSidebar("Tidy the settings page")).toBeNull();
    expect(inSidebar("Order the badges")).toBeTruthy();
    expect(source.getState()!.sessions.find(({ id }) => id === "mine")!.mission?.id).toBe(
      missionId,
    );
  });

  test("from its page, with what it asks in the focus", async () => {
    const source = sample((all) => {
      const at = all.sample.sessions.findIndex(({ id }) => id === "mine");
      all.sample.sessions[at] = needing(
        "mine",
        "question",
        now - minute,
        { title: "Tidy the settings page" },
        questionRequest("mine-asks"),
      );
    });
    const { user } = renderApp({ source });
    act(() => showSession(source, "mine"));
    await user.click(await screen.findByRole("button", { name: "Session menu" }));
    await menuOpened();
    await user.click(entry(label));
    await waitFor(() => expect(focused()).toBe(search()));
    await user.keyboard("release{Enter}");
    await waitFor(() => expect(focused()).toBe(inQuestion("Move session")));
    const { seen, stop } = watchFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(view()).toEqual(movedInto("mine")));
    const conversation = await waitFor(() => {
      const found = document.querySelector('[data-region="project"] [data-conversation="mine"]');
      expect(found?.contains(focused())).toBe(true);
      return found!;
    });
    await act(() => fakeTurn(1000));
    stop();
    expect(conversation.contains(focused())).toBe(true);
    expect(seen.every((one) => conversation.contains(one))).toBe(true);
    act(() => goBack());
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "mine" }));
  });

  test("from the page of a session that the search found", async () => {
    const source = sample();
    const { user } = renderApp({ source });
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.keyboard("invitation");
    await user.click(await screen.findByRole("option", { name: /Write the invitation/ }));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "last" }));
    await user.click(await screen.findByRole("button", { name: "Session menu" }));
    await menuOpened();
    await user.click(entry(label));
    await waitFor(() => expect(focused()).toBe(search()));
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(focused()).toBe(inQuestion("Move session")));
    const { seen, stop } = watchFocus();
    await user.keyboard("{Enter}");
    const box = await reply();
    await waitFor(() => expect(focused()).toBe(box));
    await act(() => fakeTurn(1000));
    stop();
    expect(seen).toEqual([box]);
    expect(view()).toEqual(movedInto("last"));
  });

  test("the list has the arrows, and Escape gives the focus back to the row", async () => {
    const source = sample();
    await withOthers(source, [{ title: "Café" }, { title: "Garden", paused: true }]);
    const { user } = renderApp({ source });
    await openList(user, "Tidy the settings page");
    expect(choices()).toEqual(["Garden", "Café", "First release for friends"]);
    const paused = within(popover()).getByRole<HTMLButtonElement>("button", { name: "Garden" });
    expect(paused.disabled).toBe(true);
    expect(popover().textContent).toContain("Paused. Resume it first.");
    await user.keyboard("{ArrowDown}");
    expect(focused()?.textContent).toBe("Café");
    await user.keyboard("{ArrowDown}{ArrowUp}{ArrowUp}cafe");
    expect(choices()).toEqual(["Café", "Make “cafe”"]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(inSidebar("Tidy the settings page")));
    expect(screen.queryByRole("dialog")).toBeNull();
    await openList(user, "Tidy the settings page");
    await user.keyboard("Café{Enter}");
    expect(choices).toThrow();
    await waitFor(() => expect(focused()).toBe(inQuestion("Move session")));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(inSidebar("Tidy the settings page")));
  });

  test("Enter takes the first project, then the answer can come before its thread is listed", async () => {
    const source = sample();
    const { user } = renderApp({ source });
    let publish: (() => Promise<unknown>) | undefined;
    intercept(source, "missions.addSession", async (_, go) => {
      publish = go;
      return { thread: "thread-of-mine" };
    });
    await openList(user, "Tidy the settings page");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(focused()).toBe(inQuestion("Move session")));
    await user.keyboard("{Enter}");
    await act(() => fakeTurn(1500));
    expect(inQuestion("Moving…").getAttribute("aria-disabled")).toBe("true");
    expect(inQuestion("Cancel").getAttribute("aria-disabled")).toBe("true");
    expect(view()).not.toEqual(movedInto("mine"));
    await act(async () => {
      await publish!();
    });
    await waitFor(() => expect(view()).toEqual(movedInto("mine")));
    const box = await reply();
    await waitFor(() => expect(focused()).toBe(box));
  });

  test("a higher permission is lowered only after a second press", async () => {
    const source = sample((all) => {
      for (const one of all.sample.sessions as { id: string; mode: string | null }[]) {
        if (one.id === "chat") one.mode = "ask";
        if (one.id === "mine") one.mode = "full-access";
      }
    });
    const { user } = renderApp({ source });
    const call = vi.spyOn(source.missions!, "call");
    const asked = () =>
      call.mock.calls
        .filter(([method]) => method === "missions.addSession")
        .map(([, params]) => (params as Params<"missions.addSession">).lowerMode);
    await openList(user, "Tidy the settings page");
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(focused()).toBe(inQuestion("Move session")));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(inQuestion("Move and lower it")).toBeTruthy());
    expect(question().textContent).toContain("This session may do more than the project allows.");
    expect(question().textContent).toContain("It keeps the lower permission");
    expect(asked()).toEqual([undefined]);
    await user.click(inQuestion("Move and lower it"));
    await waitFor(() => expect(view()).toEqual(movedInto("mine")));
    expect(asked()).toEqual([undefined, true]);
    expect(source.getState()!.sessions.find(({ id }) => id === "mine")!.mode).toBe("ask");
  });

  test("Try again after a refusal never carries the permission to lower the mode", async () => {
    const source = sample();
    const { user } = renderApp({ source });
    const calls: Params<"missions.addSession">[] = [];
    intercept(source, "missions.addSession", async (params) => {
      calls.push(params);
      if (calls.length === 2) throw new MissionError("The project is paused.", "project_paused");
      throw new MissionError("The permission is higher.", errorCode.modeTooHigh);
    });
    await openList(user, "Tidy the settings page");
    await user.keyboard("{Enter}");
    await user.click(await waitFor(() => inQuestion("Move session")));
    await user.click(inQuestion("Move and lower it"));
    expect((await failure()).textContent).toBe("The project is paused.");
    await user.click(inQuestion("Try again"));
    expect(inQuestion("Move and lower it")).toBeTruthy();
    expect(calls.map((call) => call.lowerMode)).toEqual([undefined, true, undefined]);
    expect(calls[2]).not.toHaveProperty("lowerMode");
  });

  test("a refusal and a lost connection stand in the question, which can be asked again", async () => {
    const source = sample();
    const { user } = renderApp({ source });
    const answers = [
      () =>
        Promise.reject(
          new MissionError("This project has too many open threads.", "limit_reached"),
        ),
      async (go: () => Promise<unknown>) => {
        await go();
        throw new MissionError("The connection was lost. Check before you try again.", "lost");
      },
    ];
    intercept(source, "missions.addSession", (_, go) => (answers.shift() ?? go)(go));
    await openList(user, "Tidy the settings page");
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(await waitFor(() => inQuestion("Move session")));
    expect((await failure()).textContent).toBe("This project has too many open threads.");
    await user.click(inQuestion("Try again"));
    await waitFor(() =>
      expect(failures()[0]?.textContent).toBe(
        "The connection was lost. The session may have moved already. Try again.",
      ),
    );
    await user.click(inQuestion("Try again"));
    await waitFor(() => expect(view()).toEqual(movedInto("mine")));
  });
});

describe("a new project from the typed name", () => {
  async function ask(source = sample(), name = "Tea timer") {
    const app = renderApp({ source });
    await openList(app.user, "Tidy the settings page");
    await app.user.keyboard(name);
    await app.user.click(within(popover()).getByRole("button", { name: `Make “${name}”` }));
    await waitFor(() => expect(question().textContent).toContain(`into a new project “${name}”?`));
    return app;
  }

  test("gets only a name, its look and the agent of the form, and the session", async () => {
    const source = sample();
    const { user } = await ask(source);
    const call = vi.spyOn(source.missions!, "call");
    await user.click(inQuestion("Move session"));
    await waitFor(() => expect(view()).toMatchObject({ thread: "thread-of-mine" }));
    const created = call.mock.calls.filter(([method]) => method === "missions.create");
    expect(created).toEqual([
      [
        "missions.create",
        {
          title: "Tea timer",
          icon: expect.any(String),
          color: expect.any(String),
          coordinator: expect.any(Object),
          worker: expect.any(Object),
        },
      ],
    ]);
    expect(view()).not.toMatchObject({ id: missionId });
    await waitFor(async () => expect(focused()).toBe(await reply()));
  });

  test("is made once, also when the session could not move or an answer was lost", async () => {
    const source = sample();
    const { user } = await ask(source);
    const lost = () => new MissionError("The connection was lost.", "lost");
    let made = 0;
    let moved = 0;
    const missions = source.missions!;
    const { call } = missions;
    vi.spyOn(missions, "call").mockImplementation((async (method: never, params: never) => {
      const go = () => call.call(missions, method, params);
      if (method === "missions.create" && ++made === 1) {
        await go();
        throw lost();
      }
      if (method === "missions.addSession" && ++moved === 1)
        throw new MissionError("No space is left.", errorCode.storageFull);
      return go();
    }) as typeof call);
    const projects = () =>
      [...missions.snapshot().rows.values()].filter(({ data }) => data.title === "Tea timer");
    await user.click(inQuestion("Move session"));
    await failure();
    await user.click(inQuestion("Try again"));
    await waitFor(() => expect(failures()[0]?.textContent).toBe("No space is left."));
    expect(question().textContent).toContain(
      "The project “Tea timer” was made, but the session could not move into it.",
    );
    await user.click(inQuestion("Try again"));
    await waitFor(() => expect(view()).toMatchObject({ thread: "thread-of-mine" }));
    expect(projects()).toHaveLength(1);
    expect(made).toBe(1);
  });

  test("is off when the name is too long, and not there with an older server", async () => {
    const source = sample();
    const { user } = renderApp({ source });
    await openList(user, "Tidy the settings page");
    const name = "x".repeat(missionLimits.title + 1);
    await user.paste(name);
    const make = within(popover()).getByRole<HTMLButtonElement>("button");
    expect(make.disabled).toBe(true);
    expect(popover().textContent).toContain("The name is too long.");
    act(() => source.missions!.sync(featuresOf([missionMovesFeature])));
    expect(choices()).toEqual([]);
    expect(popover().textContent).toContain("No project has that name.");
    act(() => source.missions!.sync(featuresOf([missionMovesFeature, missionNamesFeature])));
    expect(choices()).toHaveLength(1);
  });

  test("says why when the agent cannot coordinate", async () => {
    const all = busyFriends();
    const source = createMockSource(
      { ...all.sample, sessions: [own("mine", "Tidy the settings page", 1)] },
      {
        agents: sampleAgents.map((agent) => ({ ...agent, tools: false })),
      },
    );
    const { user } = renderApp({ source });
    await openRowMenu("Tidy the settings page");
    await user.click(entry(label));
    expect(popover().textContent).toContain(
      "There is no project on this computer yet. Type a name to make one.",
    );
    await waitFor(() => expect(focused()).toBe(search()));
    await user.keyboard("Kites{Enter}");
    await waitFor(() =>
      expect(failures()[0]?.textContent).toBe(
        "Sample agent can’t use Whaleshark’s tools to manage parts and start sessions.",
      ),
    );
    expect(isOff(inQuestion("Move session"))).toBe(true);
  });
});

describe("who can move", () => {
  test("only the person's own sessions that are not archived, and only with the right server", async () => {
    const source = sample((all) => {
      all.sample.sessions.push(
        own("away", "Started from the laptop", 30, {
          startedBy: awaySessionId({
            role: "from",
            computer: "00000000-0000-4000-8000-000000000001",
            session: "other",
          }),
        }),
        own("run", "Water the plants", 31, { automation: "s1" } as never),
      );
    });
    const { user } = renderApp({ source });
    await openRowMenu("Started from the laptop");
    expect(entries()).not.toContain(label);
    await user.keyboard("{Escape}");
    await openRowMenu("Tidy the settings page");
    expect(entries()).toContain(label);
    act(() => source.missions!.sync(featuresOf(null)));
    expect(isOff(entry(label))).toBe(true);
    act(() => source.missions!.sync(featuresOf([])));
    expect(entries()).not.toContain(label);
    await user.keyboard("{Escape}");
    act(() => source.missions!.sync({ source: "sample" }));
    act(() => showSession(source, "names"));
    await reply();
    await user.click(button("Thread menu"));
    await menuOpened();
    expect(entries()).not.toContain(label);
  });

  test("not a session on its way to another computer", async () => {
    const source = sample();
    renderApp({ source });
    const mine = source.getState()!.sessions.find(({ id }) => id === "mine")!;
    act(() =>
      source.put({
        sessions: [
          { ...mine, move: { step: "packing", computer: "c", name: "mars" } } as unknown as Session,
        ],
      }),
    );
    await openRowMenu("Tidy the settings page");
    expect(isOff(entry(label))).toBe(true);
  });
});

describe("taking a thread out of the project", () => {
  const takeOutLabel = /^Take out of the project/;
  async function withMoved(at: "list" | "thread" = "list") {
    const source = sample();
    await source.missions!.call("missions.addSession", { id: missionId, session: "mine" });
    const app = await openProject({ source });
    if (at === "thread") {
      act(() => showSession(source, "mine"));
      await reply();
    }
    return app;
  }
  const line = () => document.querySelector<HTMLElement>('[data-thread="thread-of-mine"]')!;
  async function openLineMenu() {
    act(() => line().focus());
    fireEvent.contextMenu(line());
    await menuOpened();
  }

  test("a thread that began in the project stays in it, and the entry says so", async () => {
    const { openMenu } = await openProject({ source: sample() });
    await openMenu("names");
    const item = entry(takeOutLabel);
    expect(isOff(item)).toBe(true);
    expect(item.textContent).toContain("It began in this project and stays in it.");
    expect(item.getAttribute("aria-keyshortcuts")).toBeNull();
    const names = entries();
    expect(names.indexOf("Take out of the project")).toBe(names.indexOf("Pin") + 1);
    expect(names.indexOf("Take out of the project")).toBeLessThan(names.indexOf("Resolve"));
  });

  test("a resolved thread outside the directory can leave from a later page of threads", async () => {
    const id = idOf("pairing");
    const source = sample(({ mission }) => {
      mission.movedIn = [id];
      const older = mission.parts.find((part) => part.id === id)!;
      mission.parts.push(
        ...Array.from({ length: missionLimits.threads }, (_, i) => ({
          ...older,
          id: idOf(`later${i}`),
          session: null,
        })),
      );
    });
    const { user } = await openProject({ source, at: threadPlace("pairing") });
    const store = source.missions!;
    const seq = store.snapshot().threads.get(id)!.seq + 1;
    act(() => store.apply([{ kind: "mission-thread", id, seq, data: { removed: true } }]));
    expect(store.snapshot().threads.has(id)).toBe(false);
    await user.click(button("Thread menu"));
    await menuOpened();
    expect(entries()).toContain("Open again");
    expect(entry(takeOutLabel).textContent).not.toContain("It began in this project");
    await waitFor(() => expect(isOff(entry(takeOutLabel))).toBe(false));
    await user.click(entry(takeOutLabel));
    await waitFor(() => expect(view()).toEqual(listPlace));
    expect(source.getState()!.sessions.find(({ id }) => id === "pairing")!.mission).toBeUndefined();
  });

  test("reopening retries a failed lookup and a late answer cannot replace the directory", async () => {
    const { user, source } = await withMoved();
    const store = source.missions!;
    const id = "thread-of-mine";
    const data = store.snapshot().threads.get(id)!;
    const seq = data.seq + 1;
    act(() => store.apply([{ kind: "mission-thread", id, seq, data: { removed: true } }]));
    const gate = held();
    let calls = 0;
    intercept(source, "missions.threads", async () => {
      if (++calls === 1) throw new MissionError("The request timed out.");
      await gate.wait;
      return { threads: [], next: null };
    });
    await openLineMenu();
    expect(isOff(entry(takeOutLabel))).toBe(true);
    expect(entry(takeOutLabel).textContent).toContain("The request timed out.");
    await user.keyboard("{Escape}");
    await openLineMenu();
    expect(isOff(entry(takeOutLabel))).toBe(true);
    expect(calls).toBe(2);
    act(() => store.apply([{ kind: "mission-thread", id, seq: seq + 1, data }]));
    expect(isOff(entry(takeOutLabel))).toBe(false);
    await act(async () => gate.release());
    expect(isOff(entry(takeOutLabel))).toBe(false);
  });

  test("from its row, the focus goes to the next row, and Undo brings it back", async () => {
    const { user, source } = await withMoved();
    const rows = [...document.querySelectorAll<HTMLElement>("[data-thread]")];
    const after = rows[rows.indexOf(line()) + 1] ?? rows[rows.indexOf(line()) - 1]!;
    const name = after.dataset.thread!;
    await openLineMenu();
    await user.click(entry(takeOutLabel));
    await waitFor(() => expect(line()).toBeNull());
    await waitFor(() => expect((focused() as HTMLElement).dataset.thread).toBe(name));
    expect(pane().getByRole("status").textContent).toContain(
      "“Tidy the settings page” left the project.",
    );
    expect(inSidebar("Tidy the settings page")).toBeTruthy();
    expect(source.getState()!.sessions.find(({ id }) => id === "mine")!.mission).toBeUndefined();
    await user.click(pane().getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(line()).toBeTruthy());
    await waitFor(() => expect(focused()).toBe(line()));
    expect(inSidebar("Tidy the settings page")).toBeNull();
    expect(pane().queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("from the open thread, the list is there; Open shows the session with its text", async () => {
    const { user, source } = await withMoved("thread");
    await user.type(await reply(), "Not sent yet");
    await user.click(button("Thread menu"));
    await menuOpened();
    await user.click(entry(takeOutLabel));
    await waitFor(() => expect(view()).toEqual(listPlace));
    await waitFor(() =>
      expect((focused() as HTMLElement).closest('[data-region="project"]')).toBeTruthy(),
    );
    await user.click(await pane().findByRole("button", { name: "Open" }));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "mine" }));
    await waitFor(() => expect(chatBox().value).toBe("Not sent yet"));
    expect(sessionDraft(source, "mine").read().text).toBe("Not sent yet");
  });

  test("the last open thread leaves the focus on the search, also after the notice ends", async () => {
    const source = sample(({ mission, sample }) => {
      mission.parts = [];
      sample.sessions = sample.sessions.filter((session) => !session.mission?.part);
    });
    await source.missions!.call("missions.addSession", { id: missionId, session: "mine" });
    const { user } = await openProject({ source });
    act(() => showSession(source, "mine"));
    await reply();
    await user.click(button("Thread menu"));
    await menuOpened();
    await user.click(entry(takeOutLabel));
    const search = await screen.findByRole("searchbox", { name: "Search threads" });
    await waitFor(() => expect(focused()).toBe(search));
    const undo = await pane().findByRole("button", { name: "Undo" });
    await user.hover(undo);
    await act(() => fakeTurn(8100));
    expect(undo.isConnected).toBe(true);
    await user.unhover(undo);
    await act(() => fakeTurn(8100));
    expect(undo.isConnected).toBe(false);
    expect(focused()).toBe(search);
  });

  test("from its page, which stays and is that of an ordinary session", async () => {
    const { user, source } = await withMoved("thread");
    await user.click(button("Thread menu"));
    await menuOpened();
    await user.click(entry("Open as a page"));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "mine" }));
    await user.click(button("Session menu"));
    await menuOpened();
    expect(entries()).not.toContain(label);
    await user.click(entry(takeOutLabel));
    await screen.findByText("“Tidy the settings page” left the project.");
    expect(view()).toMatchObject({ kind: "session", id: "mine" });
    await user.click(button("Open"));
    await waitFor(() => expect(focused()).toBe(chatBox()));
    expect(view()).toMatchObject({ kind: "session", id: "mine" });
    await act(() => fakeTurn(8100));
    expect(button("Undo")).toBeTruthy();
    await user.click(button("Session menu"));
    await menuOpened();
    expect(entries()).toContain(label);
    expect(entries()).toContain("Pin");
    await user.keyboard("{Escape}");
    await user.click(button("Undo"));
    await waitFor(() =>
      expect(source.getState()!.sessions.find(({ id }) => id === "mine")!.mission?.id).toBe(
        missionId,
      ),
    );
    expect(view()).toMatchObject({ kind: "session", id: "mine" });
    expect(screen.queryByText("“Tidy the settings page” left the project.")).toBeNull();
  });

  test("a refused Undo says why", async () => {
    const { user, source } = await withMoved();
    await openLineMenu();
    await user.click(entry(takeOutLabel));
    const undo = await pane().findByRole("button", { name: "Undo" });
    await act(() => source.missions!.call("missions.pause", { id: missionId, paused: true }));
    await user.click(undo);
    expect((await failure()).textContent).toContain("This project is paused.");
  });

  test("works in a paused project, and is not there in an archived one or with an older server", async () => {
    const { user, source, openMenu } = await withMoved();
    await act(() => source.missions!.call("missions.pause", { id: missionId, paused: true }));
    await openLineMenu();
    expect(isOff(entry(takeOutLabel))).toBe(false);
    act(() => source.missions!.sync(featuresOf([])));
    expect(entries()).not.toContain("Take out of the project");
    act(() => source.missions!.sync({ source: "sample" }));
    expect(entries()).toContain("Take out of the project");
    await user.keyboard("{Escape}");
    await act(() => source.missions!.call("missions.archive", { id: missionId, archived: true }));
    await openMenu("names");
    expect(entries()).not.toContain("Take out of the project");
  });
});
