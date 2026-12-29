import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands";
import { sessionDraft } from "../composer";
import { currentConversationId, showOpenThread, type MockFile, type Session } from "../sessions";
import type { Microphone } from "../dictation";
import { isSessionVisible } from "../notifications";
import { ownRequestCard } from "../requests";
import {
  createMockDictationSource,
  currentView,
  getHistory,
  openSettings,
  renderApp,
  setWindowSize,
  showView,
} from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId, ruleChangeId } from "../test/missions";
import { createMockSource } from "../test/sessions";
import { agentItem } from "../test/timeline";

beforeEach(useFastClock);

type Mission = ReturnType<typeof friends>["mission"];
type Sample = ReturnType<typeof friends>["sample"];
type User = ReturnType<typeof renderApp>["user"];

const idOf = (name: string) => name.padEnd(22, "_");
const madeBy = (name: string, title: string) => ({
  thread: { id: idOf(name), title },
  session: name,
});
const list = { kind: "mission", machine: "local", id: missionId } as const;
const paired = { ...list, thread: idOf("pairing") };
const keptUnder = "whaleshark.project-files";

const files: MockFile[] = [
  { path: "cups.html", content: "<h1>Cups</h1>", ...madeBy("pairing", "Pairing a phone") },
  {
    path: "sizes.csv",
    content: "Cup,Size\nSmall,200\n",
    ...madeBy("windows", "Windows installer"),
  },
  { path: "mine.txt", content: "What I wrote" },
  { path: "plan.txt", content: "First the hub", session: "chat" },
  { path: "gone.txt", content: "Left behind", ...madeBy("gone", "A thread that is gone") },
  { path: "old.txt", content: "Removed", removedAt: Date.now() },
];

function sourceOf(change: (mission: Mission, sample: Sample) => void = () => {}) {
  const { sample, mission } = friends();
  mission.library = files;
  change(mission, sample);
  return createMockSource(sample, { missions: [mission] });
}

const all = (session: string) =>
  document.querySelectorAll<HTMLElement>(`[data-conversation="${session}"]`);

/** Fails when a conversation comes to the page while the page still has another one of its session. */
function watchForTwo() {
  let most = 0;
  const insert = (name: "appendChild" | "insertBefore") => {
    const original = Node.prototype[name] as (...given: unknown[]) => Node;
    vi.spyOn(Node.prototype, name).mockImplementation(function (this: Node, ...given: unknown[]) {
      const inserted = original.apply(this, given);
      const own = given[0];
      if (own instanceof Element && own.isConnected) {
        const drawn = [...own.querySelectorAll<HTMLElement>("[data-conversation]")];
        if (own.matches("[data-conversation]")) drawn.push(own as HTMLElement);
        for (const { dataset } of drawn) most = Math.max(most, all(dataset.conversation!).length);
      }
      return inserted;
    } as never);
  };
  insert("appendChild");
  insert("insertBefore");
  onTestFinished(() => {
    vi.restoreAllMocks();
    expect(most).toBe(1);
  });
}

async function open({
  source = sourceOf(),
  at = list,
  ...options
}: Omit<NonNullable<Parameters<typeof renderApp>[0]>, "source"> & {
  source?: ReturnType<typeof sourceOf>;
  at?: typeof list | typeof paired;
} = {}) {
  watchForTwo();
  localStorage.setItem(
    "whaleshark.project-panes",
    JSON.stringify({ [`local/${missionId}`]: { tab: "context", added: [], open: true } }),
  );
  const app = renderApp({ source, ...options });
  act(() => showView(at));
  await waitFor(() => expect(all("chat")).toHaveLength(1));
  await pane().findByRole("button", { name: "View of the files" });
  return { ...app, source };
}

const pane = () => within(screen.getByRole("complementary", { name: "Project pane" }));
const row = (name: string) =>
  within(pane().getByRole("region", { name: "Files" })).getByRole("button", {
    name: (label) => label.startsWith(`${name}, `),
  });
const dialog = () => screen.getByRole("dialog");
const file = () => within(dialog()).getByRole("region", { name: "File" });
const conversation = (name: string | RegExp = /^(Chat|Thread: .*)$/) =>
  within(dialog()).getByRole("region", { name });
const press = (user: User, name: string) =>
  user.click(within(dialog()).getByRole("button", { name }));
const box = async (name = "Reply in the thread") =>
  within(dialog()).findByRole<HTMLTextAreaElement>("textbox", { name });
const chatOnPage = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const focused = () => document.activeElement;
const visible = (id: string) => isSessionVisible(`local/${id}`);
const sessionOf = (element: Element) =>
  element.closest<HTMLElement>("[data-conversation]")?.dataset.conversation;

const listening = { name: /^Listening with / };
async function openDictating() {
  const stopped = vi.fn(async () => {});
  const start = vi.fn<Microphone["start"]>(async () => stopped);
  const dictation = createMockDictationSource({
    ticker: () => () => {},
    microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
  });
  const app = await open({ dictation });
  await app.user.click(await chatOnPage());
  await app.user.keyboard("{Control>}{Shift>}d{/Shift}{/Control}");
  await screen.findByRole("img", listening);
  return { ...app, stopped };
}

async function look(user: User, name: string) {
  await user.click(row(name));
  await screen.findByRole("dialog", { name });
  await waitFor(() => expect(focused()).toBe(file()));
}
const isClosed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

async function choose(user: User, from: string, to: string) {
  await press(user, from);
  await user.click(await screen.findByRole("menuitemradio", { name: to }));
}

describe("which conversation", () => {
  test("a file of a thread has that thread beside it, and the chat to choose", async () => {
    const { user } = await open();
    await look(user, "cups.html");
    expect(sessionOf(await box())).toBe("pairing");
    expect(conversation().getAttribute("aria-label")).toBe("Thread: Pairing a phone");
    await press(user, "Pairing a phone");
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
      ["Pairing a phone", "true"],
      ["Chat", "false"],
    ]);
  });

  test.each([
    ["the person", "mine.txt"],
    ["the coordinator", "plan.txt"],
    ["a thread that is gone", "gone.txt"],
  ])("a file of %s has only the chat, with its name as plain text", async (_, name) => {
    const { user } = await open();
    await look(user, name);
    expect(sessionOf(await box("Message"))).toBe("chat");
    const chat = within(conversation("Chat"));
    expect(chat.getByRole("heading", { name: "Chat" })).toBeTruthy();
    expect(chat.queryByRole("button", { name: "Chat" })).toBeNull();
  });

  test("a removed file has its conversation too", async () => {
    const { user } = await open();
    await user.click(pane().getByRole("button", { name: "View of the files" }));
    await user.click(await screen.findByRole("menuitem", { name: /^Removed/ }));
    await user.click(await pane().findByRole("button", { name: /^old\.txt/ }));
    expect(sessionOf(await box("Message"))).toBe("chat");
  });

  test("each of the two has its own draft, and choosing puts the focus into its box", async () => {
    const { user } = await open();
    await look(user, "cups.html");
    await user.type(await box(), "To the thread");
    await choose(user, "Pairing a phone", "Chat");
    await waitFor(async () => expect(focused()).toBe(await box("Message")));
    expect(all("pairing")).toHaveLength(0);
    await user.keyboard("To the chat");
    await choose(user, "Chat", "Pairing a phone");
    await waitFor(async () => expect(focused()).toBe(await box()));
    expect((await box()).value).toBe("To the thread");
    expect((await box()).selectionStart).toBe("To the thread".length);
    await user.keyboard("{Escape}");
    await isClosed();
    expect((await chatOnPage()).value).toBe("To the chat");
  });

  test("the title of a thread shows characters that would change how it reads", async () => {
    const source = sourceOf(({ parts }) => {
      parts![0]!.title = "Pairing\u202e a phone";
    });
    const { user } = await open({ source });
    await look(user, "cups.html");
    await box();
    expect(conversation().querySelector("h2")!.textContent).toBe("Pairing[U+202E] a phone");
  });

  test("a thread whose session was not read yet, and one whose session cannot be had", async () => {
    let settled = () => {};
    const source = sourceOf((_, sample) => {
      sample.sessions = sample.sessions.filter(({ id }) => id !== "pairing");
    });
    vi.spyOn(source, "showReference").mockImplementation((id, done) => {
      if (id === "pairing" && done) settled = done;
      return () => {};
    });
    const { user } = await open({ source });
    await look(user, "cups.html");
    expect(await within(conversation()).findByText("Loading the thread…")).toBeTruthy();
    act(() => settled());
    expect(sessionOf(await box("Message"))).toBe("chat");
    expect(within(dialog()).queryByRole("button", { name: "Chat" })).toBeNull();
  });

  test("the chat has the colour of the project, a thread has not", async () => {
    const source = sourceOf(({ mission }) => {
      mission.color = "teal";
    });
    const { user } = await open({ source });
    await look(user, "cups.html");
    await box();
    expect(conversation().style.getPropertyValue("--user-msg-bg")).toBe("");
    await choose(user, "Pairing a phone", "Chat");
    await box("Message");
    expect(conversation().style.getPropertyValue("--user-msg-bg")).not.toBe("");
  });
});

describe("one conversation, one place", () => {
  test("a draft of the page is in the box beside the file, and comes back", async () => {
    const { user } = await open();
    await user.type(await chatOnPage(), "Half a ");
    await look(user, "mine.txt");
    expect((await box("Message")).value).toBe("Half a ");
    expect(all("chat")).toHaveLength(1);
    await user.type(await box("Message"), "sentence");
    await press(user, "Close");
    await isClosed();
    expect((await chatOnPage()).value).toBe("Half a sentence");
    expect(all("chat")).toHaveLength(1);
  });

  test("a thread that is open behind Context goes along, and is there once after", async () => {
    const { user } = await open({ at: paired });
    act(() => showOpenThread());
    await user.type(await screen.findByRole("textbox", { name: "Reply in the thread" }), "Yes, ");
    await user.click(pane().getByRole("tab", { name: /^Context/ }));
    expect(all("pairing")).toHaveLength(1);
    await look(user, "cups.html");
    await user.type(await box(), "please");
    expect(all("pairing")).toHaveLength(1);
    await user.keyboard("{Escape}");
    await isClosed();
    await user.click(pane().getByRole("tab", { name: /^Threads/ }));
    const reply = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in the thread",
    });
    expect(reply.value).toBe("Yes, please");
    expect(all("pairing")).toHaveLength(1);
  });

  test("sends to the thread, whose answer comes in view", async () => {
    const { user, source } = await open();
    const send = vi.spyOn(source, "send");
    await look(user, "cups.html");
    await user.type(await box(), "Make it bigger{Enter}");
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]![0]).toBe("pairing");
    expect(await within(conversation()).findByText("Make it bigger")).toBeTruthy();
  });

  test("what a thread asks is answered in the window", async () => {
    const { user } = await open();
    await look(user, "sizes.csv");
    await box();
    const card = ownRequestCard("windows")!;
    expect(dialog().contains(card)).toBe(true);
    await user.click(within(card).getByRole("button", { name: /^Allow/ }));
    await waitFor(() => expect(ownRequestCard("windows")).toBeNull());
  });

  test("a dictation goes on in the box that shows, where Escape cancels it first", async () => {
    const { user, stopped } = await openDictating();
    await look(user, "mine.txt");
    const listens = await within(conversation()).findByRole("img", listening);
    expect(sessionOf(listens)).toBe("chat");
    expect(stopped).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(stopped).toHaveBeenCalled());
    expect(dialog()).toBeTruthy();
    await user.keyboard("{Escape}");
    await isClosed();
  });

  test.each([
    ["the thread beside the file", false],
    ["the chat hidden", true],
  ])("with %s, Escape leaves a dictation behind the window alone", async (_, hidesChat) => {
    localStorage.setItem(keptUnder, JSON.stringify({ hidesChat }));
    const { user, stopped } = await openDictating();
    await look(user, "cups.html");
    if (!hidesChat) await box();
    await user.keyboard("{Escape}");
    await isClosed();
    expect(sessionOf(screen.getByRole("img", listening))).toBe("chat");
    expect(stopped).not.toHaveBeenCalled();
  });

  test("commands act on the one in the window before the person uses it", async () => {
    const { user } = await open();
    await look(user, "cups.html");
    await box();
    expect(currentConversationId()).toBe("pairing");
    const model = commandById("composer.model");
    expect(model.available()).toBe(true);
    await act(async () => void runCommand(model));
    const opener = () => document.querySelector('[aria-haspopup="dialog"][aria-expanded="true"]');
    await waitFor(() => expect(sessionOf(opener()!)).toBe("pairing"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(opener()).toBeNull());
    await press(user, "Hide the chat");
    expect(currentConversationId()).toBeNull();
    await user.keyboard("{Escape}");
    await isClosed();
    await waitFor(() => expect(currentConversationId()).toBe("chat"));
  });

  test("files that are dropped on it are attached there", async () => {
    const { user, source } = await open();
    await look(user, "cups.html");
    await box();
    const files = [new File(["hello"], "notes.txt", { type: "text/plain" })];
    fireEvent.drop(within(conversation()).getByLabelText("Conversation"), {
      dataTransfer: { types: ["Files"], files },
    });
    const names = (id: string) =>
      sessionDraft(source, id)
        .read()
        .chips.map((chip) => chip.file.name);
    await waitFor(() => expect(names("pairing")).toEqual(["notes.txt"]));
    expect(names("chat")).toEqual([]);
  });

  test("counts as visible in the window, and not behind it", async () => {
    const { user } = await open();
    expect(visible("chat")).toBe(true);
    await look(user, "cups.html");
    await box();
    expect([visible("chat"), visible("pairing")]).toEqual([false, true]);
    await press(user, "Hide the chat");
    expect([visible("chat"), visible("pairing")]).toEqual([false, false]);
    await user.keyboard("{Escape}");
    await isClosed();
    await waitFor(() => expect(visible("chat")).toBe(true));
  });
});

describe("hiding", () => {
  test("is kept for the next file, gives the page its chat back, and moves no focus", async () => {
    const { user } = await open();
    await look(user, "mine.txt");
    await box("Message");
    await press(user, "Hide the chat");
    expect(within(dialog()).queryByRole("region", { name: "Chat" })).toBeNull();
    expect(focused()).toBe(within(file()).getByRole("button", { name: "Show the chat" }));
    await waitFor(() => expect(all("chat")).toHaveLength(1));
    expect(dialog().contains(all("chat")[0]!)).toBe(false);
    await user.keyboard("{Escape}");
    await isClosed();
    await look(user, "cups.html");
    expect(within(dialog()).queryByRole("region", { name: /^Thread/ })).toBeNull();
    expect(JSON.parse(localStorage.getItem(keptUnder)!)).toMatchObject({ hidesChat: true });
    await press(user, "Show the chat");
    expect(sessionOf(await box())).toBe("pairing");
  });

  test("from another window takes the focus out of the box to the button", async () => {
    const { user } = await open();
    await look(user, "mine.txt");
    await user.click(await box("Message"));
    act(() => {
      localStorage.setItem(keptUnder, JSON.stringify({ sort: "added", hidesChat: true }));
      window.dispatchEvent(new StorageEvent("storage", { key: keptUnder }));
    });
    expect(focused()).toBe(within(file()).getByRole("button", { name: "Show the chat" }));
  });

  test.each([
    ["from before", { sort: "name" }],
    ["with something else in it", { sort: "name", hidesChat: "no" }],
  ])("a stored choice %s shows the conversation", async (_, stored) => {
    localStorage.setItem(keptUnder, JSON.stringify(stored));
    const { user } = await open();
    await look(user, "mine.txt");
    expect(await box("Message")).toBeTruthy();
  });
});

describe("a newer version", () => {
  const replace = (source: ReturnType<typeof sourceOf>) =>
    act(() =>
      source.putFile(missionId, {
        path: "cups.html",
        content: "<h1>Bigger cups</h1>",
        ...madeBy("pairing", "Pairing a phone"),
      }),
    );
  const shownPage = () => file().querySelector("iframe")?.srcdoc;

  test("opens beside the conversation, which stays with its text and the focus", async () => {
    const { user, source } = await open();
    await look(user, "cups.html");
    await user.type(await box(), "Thanks, ");
    const before = all("pairing")[0];
    replace(source);
    expect(await within(file()).findByText("This file was replaced by a newer one.")).toBeTruthy();
    expect(within(dialog()).getByText("cups.html was replaced by a newer one.").role).toBe(
      "status",
    );
    await waitFor(() => expect(shownPage()).toContain("<h1>Cups</h1>"));
    await press(user, "Open the new one");
    await waitFor(() => expect(shownPage()).toContain("Bigger"));
    expect(focused()).toBe(await box());
    await user.keyboard("good");
    expect((await box()).value).toBe("Thanks, good");
    expect(all("pairing")[0]).toBe(before);
    expect(within(dialog()).queryByText(/was replaced/)).toBeNull();
  });

  test("moves the focus from its button to the file, and back to the new row at the end", async () => {
    const { user, source } = await open();
    await look(user, "cups.html");
    await box();
    replace(source);
    const button = await within(file()).findByRole("button", { name: "Open the new one" });
    act(() => button.focus());
    await user.keyboard("{Enter}");
    expect(focused()).toBe(file());
    await user.keyboard("{Escape}");
    await isClosed();
    await waitFor(() => expect(focused()).toBe(row("cups.html")));
  });

  test("leaves the conversation that was chosen", async () => {
    const { user, source } = await open();
    await look(user, "cups.html");
    await choose(user, "Pairing a phone", "Chat");
    await box("Message");
    replace(source);
    await user.click(await within(file()).findByRole("button", { name: "Open the new one" }));
    expect(conversation("Chat")).toBeTruthy();
  });

  test("in a narrow window its line is also at the conversation, and leads to the file", async () => {
    const { user, source } = await open({ width: 700 });
    await look(user, "cups.html");
    await press(user, "Show the chat");
    await box();
    replace(source);
    await user.click(
      await within(conversation()).findByRole("button", { name: "Open the new one" }),
    );
    expect(within(dialog()).queryByRole("region", { name: /^Thread/ })).toBeNull();
    expect(focused()).toBe(file());
    await waitFor(() => expect(shownPage()).toContain("Bigger"));
  });
});

describe("keys and leaving", () => {
  test("Tab goes through the file first, and closing leads back to the row", async () => {
    const { user } = await open();
    await look(user, "mine.txt");
    await box("Message");
    await user.tab();
    expect(focused()).toBe(within(file()).getByRole("button", { name: "Copy the text" }));
    await press(user, "Close");
    await isClosed();
    await waitFor(() => expect(focused()).toBe(row("mine.txt")));
  });

  test("Escape closes what is open above the window, and then only the window", async () => {
    const { user } = await open();
    await user.click(pane().getByRole("button", { name: "Make wide" }));
    await look(user, "cups.html");
    await press(user, "Pairing a phone");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await user.type(await box(), "/");
    await within(conversation()).findByRole("listbox");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect((await box()).value).toBe("/");
    await user.keyboard("{Escape}");
    await isClosed();
    expect(pane().getByRole("button", { name: "Show the chat" })).toBeTruthy();
  });

  test("a thread in the chat closes the window and opens there with the focus", async () => {
    const { user } = await open();
    await look(user, "mine.txt");
    await box("Message");
    await user.click(
      within(conversation()).getAllByRole("button", { name: /Invite a friend by link/ })[0]!,
    );
    await isClosed();
    expect(currentView(getHistory())).toEqual({ ...list, thread: idOf("invite") });
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
    expect(sessionOf(focused()!)).toBe("invite");
  });

  test("a link to another project in the conversation closes it and opens that one", async () => {
    const other = idOf("other");
    const { sample, mission } = friends();
    sample.timelines!.chat = [agentItem(1, `See whaleshark://project/${other}.`)];
    const second = { mission: { ...mission.mission, id: other, title: "Second", session: null } };
    const source = createMockSource(sample, {
      missions: [{ ...mission, library: files }, second],
    });
    const { user } = await open({ source });
    await look(user, "mine.txt");
    await box("Message");
    await user.click(await within(conversation()).findByRole("button", { name: "Second" }));
    await isClosed();
    expect(currentView(getHistory())).toEqual({ ...list, id: other });
  });

  test("the thread that is open already behind Context closes it too", async () => {
    const { user } = await open({ at: paired });
    await look(user, "mine.txt");
    await box("Message");
    act(() => showOpenThread());
    await isClosed();
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Reply in the thread")));
    expect(all("pairing")).toHaveLength(1);
  });

  test("the settings of the project open over it, and leave it as it was", async () => {
    const source = sourceOf((mission, { timelines }) => {
      timelines!.chat = [];
      Object.assign(mission.mission, { opening: "waits", standIn: ["goal"] });
    });
    const { user } = await open({ source });
    await look(user, "mine.txt");
    await box("Message");
    await user.click(await within(conversation()).findByRole("button", { name: "Add a folder" }));
    await user.click(await screen.findByRole("dialog", { name: "Project settings" }));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Project settings" })).toBeNull(),
    );
    expect(dialog().contains(focused())).toBe(true);
    await user.keyboard("{Escape}");
    await isClosed();
  });

  test("Escape closes the command palette over it, and not the window", async () => {
    const { user } = await open();
    await look(user, "mine.txt");
    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(2));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
    await waitFor(() => expect(dialog().contains(focused())).toBe(true));
    expect(file()).toBeTruthy();
  });

  test("a change of the rules in the chat closes it and shows the rules", async () => {
    const rules = { change: ruleChangeId, added: "- Ask first.", removed: "", undone: false };
    const source = sourceOf((_, { timelines }) => {
      const line = { id: "rules", kind: "notice", text: "Rules", rules, time: Date.now() } as const;
      timelines!.chat = [...timelines!.chat!, line];
    });
    const { user } = await open({ source });
    await look(user, "mine.txt");
    await box("Message");
    await user.click(await within(conversation()).findByRole("button", { name: "Show the rules" }));
    await isClosed();
    const tab = pane().getByRole("tab", { name: "Rules", selected: true });
    await waitFor(() => expect(focused()).toBe(tab));
  });

  test("closing leads to the way to the pane when the window hides the row by then", async () => {
    const { user } = await open();
    await look(user, "mine.txt");
    act(() => setWindowSize(600));
    await user.keyboard("{Escape}");
    await isClosed();
    await waitFor(() =>
      expect(focused()).toBe(screen.getByRole("button", { name: /^Project pane/ })),
    );
  });

  test("Settings close it", async () => {
    const { user } = await open();
    await look(user, "mine.txt");
    await box("Message");
    act(() => openSettings());
    await isClosed();
    expect(currentView(getHistory()).kind).toBe("settings");
    expect(focused()?.closest("[data-region]")).toBeNull();
  });

  test("a project that goes away takes it along", async () => {
    const { user, source } = await open();
    await look(user, "mine.txt");
    act(() =>
      source.missions!.apply([
        { kind: "mission", id: missionId, seq: 1e9, data: { removed: true } } as never,
      ]),
    );
    await isClosed();
  });
});

test("in an archived project the bar stands in the place of the box", async () => {
  const source = sourceOf(({ mission }) => {
    mission.archivedAt = Date.now();
  });
  const { user } = await open({ source });
  await look(user, "cups.html");
  expect(
    await within(conversation()).findByRole("group", { name: "Archived project" }),
  ).toBeTruthy();
  expect(within(dialog()).queryByRole("textbox")).toBeNull();
  await choose(user, "Pairing a phone", "Chat");
  await waitFor(() =>
    expect(focused()).toBe(within(conversation()).getByLabelText("Conversation")),
  );
});

test("in a paused project the bar stands there, until the project goes on", async () => {
  const { user, source } = await open();
  await look(user, "cups.html");
  await user.type(await box(), "Later");
  await act(() => source.missions!.call("missions.pause", { id: missionId, paused: true }));
  await within(conversation()).findByRole("group", { name: "Paused project" });
  expect(within(dialog()).queryByRole("textbox")).toBeNull();
  await choose(user, "Pairing a phone", "Chat");
  await waitFor(() =>
    expect(focused()).toBe(within(conversation()).getByLabelText("Conversation")),
  );
  await choose(user, "Chat", "Pairing a phone");
  await press(user, "Resume");
  expect((await box()).value).toBe("Later");
});

describe("a narrow window", () => {
  test("begins with the file, and shows one side at a time with its place kept", async () => {
    const { user } = await open({ width: 700 });
    await look(user, "sizes.csv");
    const table = await within(file()).findByRole("table");
    await user.click(within(file()).getByRole("button", { name: "Raw" }));
    expect(table.isConnected).toBe(false);
    expect(within(dialog()).queryByRole("region", { name: /^Thread/ })).toBeNull();
    await press(user, "Show the chat");
    const back = within(conversation()).getByRole("button", { name: "Show the file" });
    expect(focused()).toBe(back);
    expect(file().inert ?? file().hasAttribute("inert")).toBe(true);
    await user.type(await box(), "Half");
    await user.click(back);
    expect(focused()).toBe(within(file()).getByRole("button", { name: "Show the chat" }));
    expect(within(file()).getByRole("button", { name: "Raw" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await press(user, "Show the chat");
    expect((await box()).value).toBe("Half");
    await user.keyboard("{Escape}");
    await isClosed();
    expect(localStorage.getItem(keptUnder)).toBeNull();
    await look(user, "sizes.csv");
    expect(within(dialog()).queryByRole("region", { name: /^Thread/ })).toBeNull();
  });

  test("keeps the side with the focus when the window becomes narrow, and both when wide", async () => {
    const { user } = await open();
    await look(user, "mine.txt");
    await user.type(await box("Message"), "Half");
    act(() => setWindowSize(600));
    expect(file().hasAttribute("inert")).toBe(true);
    expect(focused()).toBe(await box("Message"));
    act(() => setWindowSize(1200));
    expect(file().hasAttribute("inert")).toBe(false);
    expect((await box("Message")).value).toBe("Half");
    act(() => within(file()).getByRole("button", { name: "Copy the text" }).focus());
    act(() => setWindowSize(600));
    expect(within(dialog()).queryByRole("region", { name: "Chat" })).toBeNull();
    expect(file().textContent).toContain("What I wrote");
  });
});

test("without a connection it stays with what was read", async () => {
  const { user, source } = await open();
  await look(user, "mine.txt");
  await box("Message");
  act(() =>
    source.missions!.sync({
      source: "server",
      state: { state: "disconnected", machine: "local", reason: "closed" } as never,
      machine: null,
      live: false,
      tooOld: false,
    }),
  );
  expect(file().textContent).toContain("What I wrote");
  expect(sessionOf(await box("Message"))).toBe("chat" satisfies Session["id"]);
});
