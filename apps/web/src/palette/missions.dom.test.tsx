import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { Session } from "../sessions";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends } from "../test/missions";
import { createMockSource, minute, project, session } from "../test/sessions";

beforeEach(useFastClock);

type Options = NonNullable<Parameters<typeof createMockSource>[1]>;
type Mission = NonNullable<Options["missions"]>[number];
type User = ReturnType<typeof renderApp>["user"];

const idOf = (name: string) => name.padEnd(22, "_");
const now = Date.now();
const template = friends(now).mission;

function shop(
  id: string,
  title: string,
  threads: Record<string, NonNullable<Mission["named"]>[string]>,
  fields: Partial<Mission["mission"]> = {},
  more: Partial<Mission> = {},
): Mission {
  const parts = Object.entries(threads).map(([name, thread]) => ({
    id: idOf(name),
    title: thread.title ?? name,
    detail: "",
    state: thread.state === "resolved" ? "done" : thread.session ? "working" : "next",
    note: "",
    session: thread.session ?? null,
    pullRequests: [],
    updatedAt: thread.since ?? now - minute,
  }));
  return {
    mission: { ...template.mission, id: idOf(id), title, session: `${id}-chat`, ...fields },
    parts,
    named: Object.fromEntries(Object.entries(threads).map(([name, one]) => [idOf(name), one])),
    needsYou: 0,
    ...more,
  };
}

const chatOf = (id: string, fields: Partial<Session> = {}) =>
  session(`${id}-chat`, { title: "The plan", mission: { id: idOf(id) }, ...fields } as never);
const worker = (
  id: string,
  of: string,
  part: string,
  title: string,
  fields: Partial<Session> = {},
) => session(id, { title, mission: { id: idOf(of), part: idOf(part) }, ...fields } as never);

const theNew = () =>
  shop(
    "new",
    "The new shop",
    {
      window: { title: "Fix the shop window", session: "window", state: "waiting" },
      rules: { title: "Write the shop rules", session: "rules" },
      sign: { title: "Paint the shop sign", since: now - 10 * minute },
      pages: { title: "Move the old pages", session: "pages", state: "resolved" },
    },
    {},
    { needsYou: 2 },
  );
const old = () =>
  shop(
    "old",
    "Old shop",
    { counter: { title: "Build the counter", session: "counter" } },
    { archivedAt: now - 5 * minute, icon: "", color: "teal" },
  );
const sessionsOfShops = () => [
  chatOf("new"),
  worker("window", "new", "window", "Mend a pane", { created: 2, lastActivity: now - minute }),
  worker("early", "new", "window", "The first shop window", { created: 1 }),
  worker("rules", "new", "rules", "Write the shop rules", { lastActivity: now - 60 * minute }),
  worker("pages", "new", "pages", "Move the old pages"),
  chatOf("old", { archivedAt: now }),
  worker("counter", "old", "counter", "Build the counter", { archivedAt: now }),
  session("mine", { title: "Shop for paint" }),
];

function start(options: Options = {}, sessions = sessionsOfShops()) {
  const source = createMockSource(
    { projects: [project("p1", "website")], sessions },
    { missions: [theNew(), old()], ...options },
  );
  return { ...renderApp({ source }), source };
}

async function openPalette(user: User, words?: string) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(field()));
  if (words) await user.paste(words);
  return dialog;
}

const field = () =>
  within(screen.getByRole("dialog", { name: "Command palette" })).getByRole<HTMLInputElement>(
    "combobox",
  );
const titleOf = (option: Element) => option.querySelector(".truncate")?.textContent;
const highlighted = () => {
  const option = document.querySelector("[role=option][data-highlighted]");
  return option ? titleOf(option) : undefined;
};
const labels = () =>
  screen
    .getAllByRole("group")
    .map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent);
const rows = (group: string) => {
  const found = screen.queryByRole("group", { name: group });
  return found ? within(found).getAllByRole("option").map(titleOf) : [];
};
const row = (name: string | RegExp) => screen.getByRole("option", { name });
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const view = () => currentView(getHistory());

describe("projects and threads in the search", () => {
  test("stand between the commands and the sessions, each session once", async () => {
    const { user } = start();
    await openPalette(user, "shop");
    expect(labels().slice(0, 3)).toEqual(["Projects", "Threads", "Sessions"]);
    expect(rows("Projects")).toEqual([
      "The new shop",
      "Old shop",
      "Search in “The new shop”",
      "Search in “Old shop”",
    ]);
    expect(rows("Threads")).toEqual([
      "Fix the shop window",
      "Paint the shop sign",
      "Write the shop rules",
    ]);
    expect(new Set(rows("Sessions"))).toEqual(new Set(["The first shop window", "Shop for paint"]));
    expect(within(row(/^The first shop window/)).getByText("The new shop")).toBeTruthy();
    expect(highlighted()).toBe("The new shop");
    expect(within(row(/^The new shop/)).getByText("2 for you")).toBeTruthy();
    expect(within(row(/^Old shop/)).getByText("Archived")).toBeTruthy();
    expect(row(/^Old shop/).querySelector("svg")!.style.color).toBe("var(--look-teal)");
    expect(within(row(/^Paint the shop sign/)).getByText("Suggested")).toBeTruthy();
    await user.clear(field());
    await user.paste("open settings");
    expect(labels()[0]).toBe("Commands");
    expect(highlighted()).toBe("Open settings");
  });

  test("have names that a screen reader reads in one piece", async () => {
    const { user } = start();
    await openPalette(user, "sho pai");
    const found = row(/^Paint the shop sign.*The new shop.*Suggested/);
    expect([...found.querySelectorAll("b")].map((piece) => piece.textContent)).toEqual([
      "Pai",
      "sho",
    ]);
    await user.clear(field());
    await user.paste("the new");
    expect(row(/^The new shop/).querySelectorAll("b")).toHaveLength(2);
  });

  test("a thread is found by the title of its session too, which then says why", async () => {
    const { user } = start();
    await openPalette(user, "mend");
    expect(rows("Threads")).toEqual(["Fix the shop window"]);
    expect(within(row(/^Fix the shop window/)).getByText("Mend a pane")).toBeTruthy();
    expect(rows("Sessions")).toEqual([]);
  });

  test.each<[string, object, [string, string | RegExp] | null]>([
    ["The new shop", { id: idOf("new") }, ["textbox", "Message"]],
    ["Old shop", { id: idOf("old") }, null],
    [
      "Fix the shop window",
      { id: idOf("new"), thread: idOf("window") },
      ["textbox", "Reply in the thread"],
    ],
    [
      "Paint the shop sign",
      { id: idOf("new"), thread: idOf("sign") },
      ["button", /^Back to the threads/],
    ],
    ["Build the counter", { id: idOf("old"), thread: idOf("counter") }, null],
  ])("Enter opens “%s”", async (name, expected, focused) => {
    const { user } = start();
    await openPalette(user, name);
    await waitFor(() => expect(highlighted()).toBe(name));
    await user.keyboard("{Enter}");
    await closed();
    expect(view()).toMatchObject({ kind: "mission", ...expected });
    if (focused) {
      const [role, label] = focused;
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole(role, { name: label })),
      );
    }
    expect(screen.queryByRole("option")).toBeNull();
  });

  test("more than five fold behind Show all, and three can be searched in", async () => {
    const missions = Array.from({ length: 8 }, (_, at) => shop(`s${at}`, `Shop ${at}`, {}));
    const { user } = start({ missions }, []);
    await openPalette(user, "shop");
    expect(rows("Projects")).toEqual([
      ...[0, 1, 2, 3, 4].map((at) => `Shop ${at}`),
      "Show all 8",
      ...[0, 1, 2].map((at) => `Search in “Shop ${at}”`),
    ]);
    await user.click(row("Show all 8"));
    expect(rows("Projects")).toHaveLength(11);
  });

  test("the highlight stays on its row when archived sessions arrive", async () => {
    let answer = () => {};
    const waits = new Promise<undefined>((resolve) => (answer = () => resolve(undefined)));
    const { user } = start({ gate: (what) => (what === "search archived" ? waits : undefined) });
    await openPalette(user, "counter");
    expect(screen.queryByText(/^No matches/)).toBeNull();
    await user.clear(field());
    await user.paste("shop");
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(highlighted()).toBe("Fix the shop window");
    await act(async () => answer());
    expect(highlighted()).toBe("Fix the shop window");
  });

  test("a server that names no threads shows them by their sessions", async () => {
    const { named: _, ...plain } = theNew();
    const { user } = start({ missions: [plain] });
    await openPalette(user, "shop rules");
    expect(rows("Threads")).toEqual(["Write the shop rules"]);
    await user.clear(field());
    await user.paste("paint");
    expect(rows("Threads")).toEqual([]);
  });

  test("a message in a chat has the name of the project as its title", async () => {
    const { user, source } = start();
    const said = (text: string) => ({ id: "said", kind: "user", text, time: now }) as const;
    source.write("new-chat", said("Order the lanterns"));
    source.write("rules", said("No lanterns here"));
    await openPalette(user, "lanterns");
    await waitFor(() =>
      expect(new Set(rows("In conversations"))).toEqual(
        new Set(["The new shop", "Write the shop rules"]),
      ),
    );
    expect(within(row(/^The new shop/)).getByText("Project")).toBeTruthy();
    expect(within(row(/^Write the shop rules/)).getByText("The new shop")).toBeTruthy();
  });
});

describe("the search in one project", () => {
  async function enter(options: Options = {}) {
    const app = start(options);
    await openPalette(app.user, "new shop");
    await app.user.click(row("Search in “The new shop”"));
    return app;
  }

  test("shows all of its threads and goes back with Escape and Backspace", async () => {
    const { user } = await enter();
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe("");
    expect(field().placeholder).toBe("Search in this project");
    expect(screen.getByRole("combobox", { name: "Search in The new shop" })).toBeTruthy();
    expect(highlighted()).toBe("Open the project");
    expect(rows("Threads")).toEqual([
      "Fix the shop window",
      "Paint the shop sign",
      "Write the shop rules",
      "Move the old pages",
    ]);
    expect(within(row(/^Fix the shop window/)).getByText("Waiting on you")).toBeTruthy();
    expect(within(row(/^Move the old pages/)).getByText("Resolved")).toBeTruthy();
    for (const key of ["{Escape}", "{Backspace}"]) {
      await user.keyboard(key);
      expect(field().value).toBe("new shop");
      await waitFor(() => expect(highlighted()).toBe("Search in “The new shop”"));
      await user.keyboard("{Enter}");
      expect(field().value).toBe("");
    }
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(field().value).toBe("new shop");
    await user.keyboard("{Escape}");
    await closed();
    await openPalette(user);
    expect(field().placeholder).toBe("Search sessions and commands");
  });

  test("finds only what is in the project", async () => {
    const { user, source } = await enter();
    const said = { id: "said", kind: "user", text: "Clean the shop floor", time: now } as const;
    source.write("rules", said);
    source.write("mine", said);
    await user.paste("shop");
    await waitFor(() => expect(rows("In conversations")).toEqual(["Write the shop rules"]));
    expect(labels()).toEqual(["Threads", "In conversations"]);
    expect(rows("Threads")).toEqual([
      "Fix the shop window",
      "Paint the shop sign",
      "Write the shop rules",
    ]);
    await user.clear(field());
    await user.paste("nothing");
    expect((await screen.findByText(/No matches for/)).textContent).toBe(
      "No matches for “nothing” in The new shop",
    );
  });

  test("Enter opens a thread, and the first row the project", async () => {
    const { user } = await enter();
    await user.keyboard("{Enter}");
    await closed();
    expect(view()).toMatchObject({ kind: "mission", id: idOf("new") });
    await openPalette(user, "search in a project");
    await user.keyboard("{Enter}{Enter}rules{Enter}");
    await closed();
    expect(view()).toMatchObject({ kind: "mission", id: idOf("new"), thread: idOf("rules") });
  });

  test("is a step that begins with the project on the screen and goes back to the step", async () => {
    const { user } = start({ missions: [old(), theNew(), shop("kites", "Kites", {})] });
    await openPalette(user);
    expect(screen.queryByRole("option", { name: "Search in a project…" })).toBeNull();
    await user.keyboard("{Escape}");
    await closed();
    await openPalette(user, "rules");
    await user.keyboard("{Enter}");
    await closed();
    await openPalette(user);
    await user.click(row("Search in a project…"));
    expect(rows("Projects")).toEqual(["The new shop", "Kites", "Old shop"]);
    expect(within(row(/^Old shop/)).getByText(/^Archived/)).toBeTruthy();
    await user.paste("kit");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("combobox", { name: "Search in Kites" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(field().value).toBe("kit");
    expect(screen.getByRole("combobox", { name: "Search in a project…" })).toBeTruthy();
    await user.clear(field());
    await user.keyboard("{Escape}");
    expect(field().placeholder).toBe("Search sessions and commands");
  });

  test("reads the threads of an archived project", async () => {
    const { user } = start();
    await openPalette(user, "old shop");
    await user.click(row("Search in “Old shop”"));
    await waitFor(() => expect(rows("Threads")).toEqual(["Build the counter"]));
    expect(screen.queryByText("Reading the project…")).toBeNull();
    await user.paste("counter");
    await user.keyboard("{Enter}");
    await closed();
    expect(view()).toMatchObject({ kind: "mission", id: idOf("old"), thread: idOf("counter") });
  });

  test("says when the project cannot be read, and shows what is known", async () => {
    const app = start();
    const { missions } = app.source;
    vi.spyOn(missions!, "failure").mockReturnValue("The disk is full");
    vi.spyOn(missions!, "known").mockReturnValue(undefined);
    await openPalette(app.user, "new shop");
    await app.user.click(row("Search in “The new shop”"));
    expect(screen.getByText("Could not read the project: The disk is full")).toBeTruthy();
    expect(rows("Threads")).toContain("Paint the shop sign");
  });

  test("follows the project only while it is open", async () => {
    const app = start();
    const left = vi.fn();
    const follow = vi.spyOn(app.source.missions!, "follow").mockReturnValue(left);
    await openPalette(app.user, "new shop");
    expect(follow).not.toHaveBeenCalled();
    await app.user.click(row("Search in “The new shop”"));
    expect(follow.mock.calls).toEqual([[idOf("new")]]);
    await app.user.keyboard("{Escape}{Escape}");
    await closed();
    expect(left).toHaveBeenCalledTimes(1);
  });
});

describe("from the message box of a project", () => {
  const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const form = () => screen.queryByRole("dialog", { name: "New project" });
  const hasFocus = (element: () => Element) =>
    waitFor(() => expect(document.activeElement).toBe(element()));

  async function openForm() {
    const { user } = start();
    act(() => showView({ kind: "mission", machine: "local", id: idOf("new") }));
    await user.click(await screen.findByRole("textbox", { name: "Message" }));
    await openPalette(user, "new project");
    await waitFor(() => expect(highlighted()).toBe("New project"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(form()).toBeTruthy());
    const name = () => within(form()!).getByRole<HTMLInputElement>("textbox", { name: "Name" });
    await hasFocus(name);
    return { user, name };
  }

  test("the form for a new project has the focus, and Escape gives it back", async () => {
    const { user } = await openForm();
    await user.keyboard("{Escape}");
    await closed();
    await hasFocus(message);
  });

  test("what is typed stands in the form, and Discard gives the focus back", async () => {
    const { user, name } = await openForm();
    await user.keyboard("Kites");
    expect(name().value).toBe("Kites");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    await closed();
    await hasFocus(message);
    expect(message().value).toBe("");
  });
});

test("a project that the search opens loses the mark that a person set", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { user, source } = start();
  await act(async () => {
    await source.markUnread("new-chat");
  });
  await openPalette(user, "the new shop");
  await waitFor(() => expect(highlighted()).toBe("The new shop"));
  await user.keyboard("{Enter}");
  await closed();
  expect(source.getState()!.sessions.find(({ id }) => id === "new-chat")!.unread).toBe(false);
});
