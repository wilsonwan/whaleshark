import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { type MissionAsk, missionLimits } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import type { DesktopNotifications } from "../desktop";
import { openNextRequest } from "../requests";
import { createAgentSource } from "../test/agents";
import { createMockSource, currentView, getHistory, renderApp, showView } from "../test/app";
import { chatCard, findChatCard, inChatCard, letCardsSettle, queryChatCard } from "../test/cards";
import { folderAsk, friends, missionId } from "../test/missions";
import { project } from "../test/sessions";

const place = { kind: "mission", machine: "local", id: missionId } as const;
const tea = "Folder for the thread List the tea notes";
const notes = "/home/sam/work/tea-notes";
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const button = (name: string, card = tea) =>
  inChatCard(card).getByRole<HTMLButtonElement>("button", { name });
const isOff = (element: HTMLElement) => element.getAttribute("aria-disabled") === "true";

type Mission = ReturnType<typeof friends>["mission"];

function sourceOf(asks: MissionAsk[], change: (mission: Mission) => Mission = (same) => same) {
  const { sample, mission } = friends();
  const projects = [...sample.projects, project("p3", "tea-notes")];
  const source = createMockSource(
    { ...sample, projects },
    { missions: [change({ ...mission, asks, needsYou: asks.length })] },
  );
  return { source, call: vi.spyOn(source.missions!, "call") };
}
type Source = ReturnType<typeof sourceOf>["source"];

async function open(
  asks: MissionAsk[],
  options: {
    settled?: boolean;
    change?: (mission: Mission) => Mission;
    around?: (source: Source) => Source;
    desktop?: Parameters<typeof renderApp>[0] extends { desktop?: infer D } | undefined ? D : never;
  } = {},
) {
  const { settled = true, change, around = (same) => same, desktop } = options;
  const { source, call } = sourceOf(asks, change);
  const app = renderApp({ source: around(source), ...(desktop && { desktop }) });
  act(() => showView(place));
  await screen.findByText(/^Joining works now/);
  if (asks.length) await findChatCard(/^Folder for the thread/);
  if (settled) letCardsSettle();
  const answers = () =>
    call.mock.calls.flatMap(([method, params]) => (method === "missions.answer" ? [params] : []));
  return { ...app, source, call, answers };
}

const answerTo = (id: string, folder: object) => ({
  id: missionId,
  ask: folderAsk(id).id,
  folder,
});

describe("the card of a folder", () => {
  test("stands above the message box and not among the messages", async () => {
    await open([folderAsk("tea")]);
    const card = chatCard(tea);
    expect(card.closest("[data-card-slot]")).toBeNull();
    expect(card.compareDocumentPosition(box())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(card.closest("[data-column]")).toBe(box().closest("[data-column]"));
    expect(card.textContent).toContain("Let this thread work in a folder?");
    expect(card.textContent).toContain(notes);
    expect(card.textContent).toContain("Only this thread gets the folder.");
    expect(card.textContent).not.toContain("so it may still ask");
    expect(card.contains(document.activeElement)).toBe(false);
  });

  test("starts the thread in its folder, with or without a worktree", async () => {
    const { user, answers } = await open([folderAsk("tea")]);
    const tree = inChatCard(tea).getByRole("checkbox", { name: "In a worktree of its own" });
    expect(tree.getAttribute("aria-checked")).toBe("true");
    await user.click(tree);
    await user.click(button("Allow once"));
    expect(answers()).toEqual([answerTo("tea", { path: notes, worktree: false })]);
    await waitFor(() => expect(queryChatCard(tea)).toBeNull());
  });

  test("offers no worktree without Git, and a no names no path", async () => {
    const { user, answers } = await open([
      folderAsk("tea", { places: [{ path: notes, git: false }] }),
    ]);
    expect(inChatCard(tea).queryByRole("checkbox")).toBeNull();
    await user.click(button("No"));
    expect(answers()).toEqual([answerTo("tea", { path: null })]);
  });

  test("lets one of several folders be chosen first", async () => {
    const places = [
      { path: "/home/sam/work/site", git: true },
      { path: "/home/sam/old/site", git: false },
    ];
    const { user, answers } = await open([folderAsk("tea", { places })]);
    const radios = inChatCard(tea).getAllByRole("radio");
    expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "false"]);
    const allow = button("Allow once");
    expect(isOff(allow)).toBe(true);
    expect(document.getElementById(allow.getAttribute("aria-describedby")!)!.textContent).toBe(
      "Choose a folder first.",
    );
    await user.click(allow);
    expect(answers()).toEqual([]);
    await user.click(radios[0]!);
    expect(inChatCard(tea).getByRole("checkbox")).toBeTruthy();
    await user.click(radios[1]!);
    expect(inChatCard(tea).queryByRole("checkbox")).toBeNull();
    await user.click(allow);
    expect(answers()).toEqual([answerTo("tea", { path: "/home/sam/old/site" })]);
  });

  test("gives a thread that is there one more folder", async () => {
    const part = "laptop".padEnd(22, "_");
    const title = "Laptop between two networks";
    const { user, answers } = await open([folderAsk("tea", { title, starts: false }, { part })]);
    const name = `Folder for the thread ${title}`;
    expect(chatCard(name).textContent).toContain("Let this thread work in one more folder?");
    expect(chatCard(name).textContent).toContain("so it may still ask.");
    expect(inChatCard(name).queryByRole("checkbox")).toBeNull();
    await user.click(button(title, name));
    expect(currentView(getHistory())).toEqual({ ...place, thread: part });
    letCardsSettle();
    await user.click(button("Allow once", name));
    expect(answers()).toEqual([answerTo("tea", { path: notes })]);
  });

  test("shows a refusal and can be answered again", async () => {
    const { user, call, answers } = await open([folderAsk("tea")]);
    call.mockRejectedValueOnce(new Error("The folder does not exist any more."));
    await user.click(button("Allow once"));
    expect((await inChatCard(tea).findByRole("alert")).textContent).toBe(
      "The folder does not exist any more.",
    );
    await user.click(button("Allow once"));
    expect(answers()).toHaveLength(2);
    await waitFor(() => expect(queryChatCard(tea)).toBeNull());
  });

  test("takes no press before it stood still", async () => {
    const { answers } = await open([folderAsk("tea")], { settled: false });
    fireEvent.click(button("Allow once"));
    fireEvent.click(button("No"));
    expect(answers()).toEqual([]);
    letCardsSettle();
    fireEvent.click(button("No"));
    expect(answers()).toHaveLength(1);
  });

  test("leaves the message box as it is, and Enter there sends the message", async () => {
    const { user, source, answers } = await open([folderAsk("tea")]);
    const send = vi.spyOn(source, "send");
    await user.click(box());
    await user.type(box(), "And the coffee notes?{Enter}");
    expect(send).toHaveBeenCalledTimes(1);
    expect(answers()).toEqual([]);
    expect(document.activeElement).toBe(box());
    expect(button("Allow once")).toBeTruthy();
  });

  test("is reached with Tab before the box, and the box has the focus after an answer", async () => {
    const { user, answers } = await open([folderAsk("tea")]);
    box().focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(button("Allow once"));
    await user.keyboard("{Enter}");
    expect(answers()).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(box()));
  });

  test("shows the one of several that waits longest", async () => {
    const now = Date.now();
    const asks = [
      folderAsk("second", { title: "Second" }, { at: now - 2000 }),
      folderAsk("first", { title: "First" }, { at: now - 3000 }),
      folderAsk("third", { title: "Third" }, { at: now - 1000 }),
    ];
    const { user } = await open(asks);
    const shown = () =>
      screen.getAllByRole("group", { name: /^Folder for/ }).map((card) => card.ariaLabel);
    expect(shown()).toEqual(["Folder for the thread First"]);
    expect(chatCard("Folder for the thread First").textContent).toContain("1 of 3");
    await user.click(button("No", "Folder for the thread First"));
    await findChatCard("Folder for the thread Second");
    expect(shown()).toEqual(["Folder for the thread Second"]);
    expect(chatCard("Folder for the thread Second").textContent).toContain("1 of 2");
    act(() => chatCard("Folder for the thread Second").focus());
    act(() => void openNextRequest());
    await waitFor(() =>
      expect(document.activeElement).toBe(queryChatCard("Folder for the thread Third")),
    );
    expect(chatCard("Folder for the thread Third").textContent).toContain("2 of 2");
  });

  test("stays in a paused project, where it cannot be answered", async () => {
    const { source, answers } = await open([folderAsk("tea")]);
    const pause = (paused: boolean) =>
      act(async () => {
        await source.missions!.call("missions.pause", { id: missionId, paused });
      });
    await pause(true);
    const bar = await screen.findByRole("group", { name: "Paused project" });
    expect(chatCard(tea).compareDocumentPosition(bar)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    letCardsSettle();
    for (const name of ["No", "Allow once"]) {
      expect(isOff(button(name))).toBe(true);
      fireEvent.click(button(name));
    }
    expect(answers()).toEqual([]);
    await pause(false);
    await waitFor(() => expect(isOff(button("Allow once"))).toBe(false));
  });

  test("folds with Later, and the line under Needs you unfolds it", async () => {
    const { user, answers } = await open([folderAsk("tea")]);
    await user.click(button("Later"));
    expect(chatCard(tea).textContent).toBe("LaterFolder for “List the tea notes”");
    expect(document.activeElement).toBe(box());
    await user.click(within(chatCard(tea)).getByRole("button"));
    expect(button("Allow once")).toBeTruthy();
    await user.click(button("Later"));
    await user.click(await screen.findByRole("button", { name: /^May the thread “List/ }));
    await waitFor(() => expect(document.activeElement).toBe(chatCard(tea)));
    expect(button("Allow once")).toBeTruthy();
    expect(answers()).toEqual([]);
  });

  test("is said once", async () => {
    const { source } = await open([]);
    const said = () =>
      [...document.querySelectorAll('[data-conversation="chat"] [aria-live="polite"] p')].filter(
        ({ textContent }) => textContent === tea,
      );
    expect(said()).toHaveLength(0);
    act(() => source.askFor(missionId, folderAsk("tea")));
    await findChatCard(tea);
    expect(said()).toHaveLength(1);
    expect(chatCard(tea).contains(document.activeElement)).toBe(false);
  });
});

test("a notice leads to the card, also when it was put away", async () => {
  type Listener = Parameters<Source["subscribeNotifications"]>[0];
  let receive: Listener = () => {};
  let click: (key: string) => void = () => {};
  const nothing = () => () => {};
  const show = vi.fn<DesktopNotifications["show"]>(() => new Promise(() => {}));
  const { getConnection, subscribeConnection } = createAgentSource({ sessions: [] });
  const { user, source } = await open([folderAsk("tea")], {
    around: (source) => ({
      ...source,
      getConnection,
      subscribeConnection,
      subscribeNotifications: (listener: Listener) => {
        receive = listener;
        return () => {};
      },
    }),
    desktop: {
      notifications: {
        supported: async () => true,
        focused: async () => false,
        show,
        close: vi.fn(),
        setBadge: async () => false,
        onFocusChange: nothing,
        onClick: (listener) => {
          click = listener;
          return () => {};
        },
      },
    },
  });
  await user.click(button("Later"));
  act(() => showView({ kind: "session", id: "mine" }));
  const chat = source.getState()!.sessions.find(({ id }) => id === "chat")!;
  act(() => source.put({ sessions: [{ ...chat, unread: true }] }));
  const request = { id: folderAsk("tea").id, kind: "question" };
  act(() => receive({ id: "n1", session: "chat", cause: "needs-you", request, at: 1 }, false));
  await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
  act(() => click(show.mock.calls[0]![0].key));
  expect(currentView(getHistory())).toEqual(place);
  await waitFor(() => expect(document.activeElement).toBe(chatCard(tea)));
  expect(button("Allow once")).toBeTruthy();
});

describe("the plus menu", () => {
  const plus = () => screen.getByRole("button", { name: "Add to the message" });
  const entry = () => screen.findByRole("menuitem", { name: /^Work in a folder…/ });

  async function choose(user: Awaited<ReturnType<typeof open>>["user"]) {
    await user.click(plus());
    await user.click(await entry());
    const question = await screen.findByRole("dialog", { name: "Let this project use a folder?" });
    const cancel = within(question).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    await user.click(within(question).getByRole("button", { name: "Choose" }));
    await user.click(await screen.findByText("tea-notes"));
  }

  test("gives the whole project a folder and begins a message", async () => {
    const { user, source } = await open([]);
    await user.type(box(), "Look at this.");
    await choose(user);
    await waitFor(() => expect(box().value).toBe("Look at this.\n\nIn the folder tea-notes: "));
    expect(source.missions!.known(missionId)!.mission.folders).toEqual(["p1", "p3"]);
    await waitFor(() => expect(document.activeElement).toBe(box()));
  });

  test("reads the folders again when they changed meanwhile", async () => {
    const { user, source } = await open([]);
    const { MissionError } = await import("../sessions");
    const real = source.missions!.call.bind(source.missions);
    vi.mocked(source.missions!.call).mockRestore();
    const updates: unknown[] = [];
    vi.spyOn(source.missions!, "call").mockImplementation(async (method, params) => {
      if (method === "missions.update" && updates.push(params) === 1)
        throw new MissionError("It changed.", "conflict");
      return real(method, params);
    });
    await choose(user);
    await waitFor(() => expect(updates).toHaveLength(2));
    expect(updates[1]).toEqual({
      id: missionId,
      folders: ["p1", "p3"],
      ifUnchanged: { folders: ["p1"] },
    });
  });

  test("tells a refusal above the message box and changes nothing", async () => {
    const { user, source } = await open([]);
    const real = source.missions!.call.bind(source.missions);
    vi.mocked(source.missions!.call).mockRestore();
    vi.spyOn(source.missions!, "call").mockImplementation((method, params) =>
      method === "missions.update"
        ? Promise.reject(new Error("This folder is gone."))
        : real(method, params),
    );
    await choose(user);
    expect((await screen.findByText("This folder is gone.")).getAttribute("role")).toBe("alert");
    expect(box().value).toBe("");
  });

  test("says why a full project takes no more", async () => {
    const folders = Array.from({ length: missionLimits.folders }, (_, index) => `f${index}`);
    const { user } = await open([], {
      change: (one) => ({ ...one, mission: { ...one.mission, folders } }),
    });
    await user.click(plus());
    const item = await entry();
    await waitFor(() => expect(isOff(item)).toBe(true));
    expect(item.textContent).toContain("A project has 20 folders at most.");
  });

  test("offers no folder in a session of its own", async () => {
    const { user } = await open([]);
    act(() => showView({ kind: "session", id: "mine" }));
    await user.click(await screen.findByRole("button", { name: "Add to the message" }));
    await screen.findByRole("menuitem", { name: "Saved prompts" });
    expect(screen.queryByRole("menuitem", { name: /^Work in a folder/ })).toBeNull();
    onTestFinished(() => void user.keyboard("{Escape}"));
  });
});
