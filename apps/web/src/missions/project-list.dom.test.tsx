import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { projectsSource } from "../test/missions";
import { connectedState } from "../test/server";
import { hour, minute, session, T0, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { failed } from "../sessions";

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

const page = () => within(screen.getByRole("region", { name: "Projects" }));
const names = () =>
  page()
    .getAllByRole("listitem")
    .map((item) => within(item).getAllByRole("button")[0]!.textContent);
const titles = () =>
  [...document.querySelectorAll("main [data-project]")].map(
    (item) => item.querySelector('[id$="-name"]')?.textContent,
  );
const card = (name: string) => page().getByRole("button", { name });
const own = (name: string) => within(card(name).closest("li")!);
const pinOf = (name: string) => own(name).getByRole("button", { name: /^(Pin|Unpin)$/ });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const headings = () =>
  page()
    .queryAllByRole("heading")
    .map((heading) => heading.textContent);

const garden = () =>
  projectsSource([
    { name: "Shop", updatedAt: T0 - 5 * minute, chat: { pinnedAt: 5 } },
    {
      name: "Cafe",
      title: "Café",
      updatedAt: T0 - hour,
      chat: { unread: true },
      working: 2,
      needsYou: 1,
    },
    { name: "Letters", updatedAt: T0 - 2 * hour, createdAt: T0 - 3 * hour },
    { name: "Old", updatedAt: T0 - 9 * hour, archived: T0 - 8 * hour, chat: { pinnedAt: 1 } },
  ]);

function open(source = garden()) {
  const app = renderApp({ source });
  act(() => showView({ kind: "missions" }));
  const isPinned = (name: string) =>
    source.getState()!.sessions.find(({ id }) => id === name)!.pinnedAt !== null;
  return { ...app, source, isPinned };
}

test("the cards say how each project stands", async () => {
  const { user } = open();
  expect(headings()).toEqual(["Pinned", "More projects"]);
  expect(names()).toEqual([
    "Shop5m ago",
    "Café1 for you · 2 working · 1h ago",
    "Letters2h ago",
    "OldArchived · 8h ago",
  ]);
  const described = card("Café").getAttribute("aria-describedby")!.split(" ");
  const [line, sign] = described.map((id) => document.getElementById(id)!);
  expect(line!.textContent).toBe("1 for you · 2 working · 1h ago");
  expect(sign!.getAttribute("aria-label")).toBe("Something new");
  expect(own("Old").queryByRole("button", { name: /pin/i })).toBeNull();
  await user.click(card("Letters"));
  expect(currentView(getHistory())).toMatchObject({
    kind: "mission",
    id: "Letters".padEnd(22, "_"),
  });
});

test("pinning keeps the card in place until the pointer leaves", async () => {
  const { user, isPinned } = open();
  await user.hover(card("Letters"));
  await user.click(pinOf("Letters"));
  await waitFor(() => expect(isPinned("Letters")).toBe(true));
  expect(pinOf("Letters").getAttribute("aria-label")).toBe("Unpin");
  expect(titles()).toEqual(["Shop", "Café", "Letters", "Old"]);
  await user.hover(button("New project"));
  expect(titles()).toEqual(["Shop", "Letters", "Café", "Old"]);
  await user.hover(card("Letters"));
  await user.click(pinOf("Letters"));
  await user.hover(button("New project"));
  await waitFor(() => expect(titles()).toEqual(["Shop", "Café", "Letters", "Old"]));
});

test("an open menu keeps the cards in place as well", async () => {
  const { user, source } = open();
  await user.hover(card("Café"));
  await user.click(own("Café").getByRole("button", { name: "Actions" }));
  await screen.findByRole("menu");
  fireEvent.pointerMove(document.body);
  act(() =>
    source.put({ sessions: [session("Letters", { ...rowOf(source, "Letters"), pinnedAt: 9 })] }),
  );
  expect(titles()).toEqual(["Shop", "Café", "Letters", "Old"]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.pointerMove(document.body);
  await waitFor(() => expect(titles()).toEqual(["Shop", "Letters", "Café", "Old"]));
});

const look = () => within(screen.getByRole("dialog", { name: "Icon and colour" }));

test("a chosen colour leaves the cards in place until its popover closes", async () => {
  const { user } = open();
  await user.hover(card("Letters"));
  await user.click(own("Letters").getByRole("button", { name: "Actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Icon and colour" }));
  for (const name of ["Teal", "Pink"]) {
    await user.click(look().getByRole("button", { name }));
    fireEvent.pointerMove(document.body);
    await waitFor(() => expect(own("Letters").getByText("just now")).toBeTruthy());
    expect(titles()).toEqual(["Shop", "Café", "Letters", "Old"]);
  }
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.pointerMove(document.body);
  await waitFor(() => expect(titles()).toEqual(["Shop", "Letters", "Café", "Old"]));
});

test("a pointer on the popover does not count as one on the cards", async () => {
  const { user } = open();
  act(() => card("Letters").focus());
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menu")));
  fireEvent.click(screen.getByRole("menuitem", { name: "Icon and colour" }));
  const teal = look().getByRole("button", { name: "Teal" });
  fireEvent.click(teal);
  await waitFor(() => expect(own("Letters").getByText("just now")).toBeTruthy());
  fireEvent.pointerMove(teal);
  expect(titles()).toEqual(["Shop", "Café", "Letters", "Old"]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(titles()).toEqual(["Shop", "Letters", "Café", "Old"]);
});

const rowOf = (source: ReturnType<typeof garden>, id: string) =>
  source.getState()!.sessions.find((row) => row.id === id)! as Parameters<typeof session>[1];

test("a card pinned by a key moves at once and keeps the focus", async () => {
  const { user } = open();
  act(() => pinOf("Letters").focus());
  await user.keyboard("{Enter}");
  expect(titles()).toEqual(["Shop", "Letters", "Café", "Old"]);
  expect(document.activeElement).toBe(pinOf("Letters"));
  act(() => card("Café").focus());
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menu")));
  await user.keyboard("p");
  await waitFor(() => expect(titles()).toEqual(["Shop", "Café", "Letters", "Old"]));
  await vi.waitFor(() => expect(document.activeElement).toBe(card("Café")));
});

test("a failed pin goes back, and the card says why", async () => {
  const source = garden();
  let answer: (outcome: Awaited<ReturnType<typeof source.pin>>) => void = () => {};
  vi.spyOn(source, "pin").mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  const { user } = open(source);
  await user.click(pinOf("Letters"));
  expect(pinOf("Letters").getAttribute("aria-label")).toBe("Unpin");
  await act(async () => answer(failed("The disk is full.")));
  expect(pinOf("Letters").getAttribute("aria-label")).toBe("Pin");
  expect(own("Letters").getByRole("alert").textContent).toBe("The disk is full.");
});

test("a search filters by name, and Escape first clears and then closes it", async () => {
  const { user } = open();
  await user.click(page().queryByRole("searchbox") ?? search());
  const field = () => screen.getByRole("searchbox", { name: "Search projects" });
  expect(document.activeElement).toBe(field());
  await user.keyboard("CAFE");
  expect(titles()).toEqual(["Café"]);
  expect(headings()).toEqual(["More projects"]);
  await user.keyboard("x");
  expect(page().getByRole("status").textContent).toBe("No project has a name like that.");
  await user.keyboard("{Escape}");
  expect(titles()).toHaveLength(4);
  expect(document.activeElement).toBe(field());
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("searchbox", { name: "Search projects" })).toBeNull();
  expect(document.activeElement).toBe(search());
  await user.click(search());
  await user.keyboard("let");
  await user.click(button("Clear the search"));
  expect(document.activeElement).toBe(field());
  await user.click(page().getByRole("heading", { name: "Pinned" }));
  expect(screen.queryByRole("searchbox", { name: "Search projects" })).toBeNull();
});
const search = () => button("Search projects");

test("the sorting and the hidden archived projects are there after a reload", async () => {
  const { user, unmount, source } = open();
  await user.click(button("Sort projects"));
  await user.click(await screen.findByRole("menuitemradio", { name: "Date created" }));
  await user.keyboard("{Escape}");
  expect(names()).toContain("Letters3h ago");
  await user.click(button("Sort projects"));
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "Show archived projects" }));
  await user.keyboard("{Escape}");
  expect(titles()).not.toContain("Old");
  unmount();
  open(source);
  expect(titles()).not.toContain("Old");
  expect(names()).toContain("Letters3h ago");
});

test("when every project is archived and hidden, one press shows them", async () => {
  localStorage.setItem("whaleshark.project-list", '{"archived":false}');
  window.dispatchEvent(new StorageEvent("storage", { key: "whaleshark.project-list" }));
  const { user } = open(projectsSource([{ name: "Old", archived: 1 }]));
  expect(page().getByRole("status").textContent).toBe("Every project is archived.");
  await user.click(button("Show archived projects"));
  expect(titles()).toEqual(["Old"]);
  expect(headings()).toEqual([]);
});

test("without a project the page says what one is", () => {
  open(projectsSource([]));
  expect(page().getAllByRole("listitem")).toHaveLength(4);
  expect(page().getByRole("button", { name: "New project" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Search projects" })).toBeNull();
  const example = document.querySelector("[data-example]")!;
  expect(example.getAttribute("aria-hidden")).toBe("true");
  expect(example.querySelector("button, a, input, [tabindex]")).toBeNull();
});

test("a name is changed on its card", async () => {
  const { user, source } = open();
  const field = () => page().getByRole("textbox", { name: "Name of the project" });
  act(() => card("Letters").focus());
  await user.keyboard("{F2}");
  await user.keyboard("Mail{Escape}");
  expect(document.activeElement).toBe(card("Letters"));
  await user.keyboard("{F2}");
  await user.clear(field());
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(card("Letters"));
  await user.keyboard("{F2}");
  await user.keyboard("Mail");
  await act(async () => {
    const id = "Letters".padEnd(22, "_");
    await source.missions!.call("missions.update", { id, title: "Post" });
  });
  await user.keyboard("{Enter}");
  expect(await page().findByText("Now “Post”")).toBeTruthy();
  await user.keyboard("{Enter}");
  await vi.waitFor(() => expect(document.activeElement).toBe(card("Mail")));
  act(() => card("Old").focus());
  await user.keyboard("{F2}");
  expect(page().queryByRole("textbox")).toBeNull();
});

test("an archived card can only be made quiet or come back, with the pin of before", async () => {
  const { user, source } = open();
  fireEvent.contextMenu(card("Old"));
  const entries = await screen.findAllByRole("menuitem");
  expect(entries.map((entry) => entry.textContent)).toEqual([
    "Copy linkC",
    "Project settingsS",
    "NotificationsCoordinator and what needs you",
    "Bring backA",
  ]);
  await user.click(entries.at(-1)!);
  act(() =>
    source.put({
      sessions: [session("Old", { mission: { id: "Old".padEnd(22, "_") }, pinnedAt: 1 })],
    }),
  );
  await waitFor(() => expect(pinOf("Old").getAttribute("aria-label")).toBe("Unpin"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the dialog of a project opens from its card", async () => {
  const { user } = open();
  fireEvent.contextMenu(card("Letters"));
  await user.click(await screen.findByRole("menuitem", { name: "Project settings" }));
  const name = await screen.findByRole<HTMLInputElement>("textbox", { name: "Name" });
  expect(name.value).toBe("Letters");
  await user.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.activeElement).toBe(card("Letters")));
});

test("the level of notices is chosen from a card, and a failed choice closes the menu", async () => {
  const { user, source } = open();
  const row = () => screen.findByRole("menuitem", { name: /^Notifications/ });
  const choose = async (name: string) => {
    const level = await screen.findByRole("menuitemradio", { name });
    act(() => level.focus());
    await user.keyboard("{Enter}");
  };
  fireEvent.contextMenu(card("Letters"));
  const entry = await row();
  act(() => entry.focus());
  await user.keyboard("{Enter}");
  await choose("Nothing");
  await waitFor(async () => expect((await row()).textContent).toBe("NotificationsNothing"));
  vi.spyOn(source.missions!, "call").mockRejectedValueOnce(new Error("The disk is full."));
  await choose("Everything");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(own("Letters").getByText("The disk is full.")).toBeTruthy();
  fireEvent.contextMenu(card("Letters"));
  expect((await row()).textContent).toBe("NotificationsNothing");
});

test("the link of a card is copied from its menu, and a failure stands at the card", async () => {
  const { user } = open();
  fireEvent.contextMenu(card("Old"));
  await user.click(await screen.findByRole("menuitem", { name: "Copy link" }));
  await screen.findByText("Copied");
  expect(await navigator.clipboard.readText()).toBe("whaleshark://project/Old___________________");
  await user.keyboard("{Escape}");
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("Denied"));
  fireEvent.contextMenu(card("Letters"));
  await user.click(await screen.findByRole("menuitem", { name: "Copy link" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(own("Letters").getByText("Could not copy the link.")).toBeTruthy();
});

test("while a computer is away its projects can only be opened, and their links copied", async () => {
  const { user, source } = open();
  act(() =>
    source.missions!.sync({
      source: "server",
      live: false,
      machine: null,
      tooOld: false,
      state: { ...connectedState(0), state: "lost" } as never,
    }),
  );
  expect(pinOf("Letters").getAttribute("aria-disabled")).toBe("true");
  act(() => card("Letters").focus());
  await user.keyboard("{F2}");
  expect(page().queryByRole("textbox")).toBeNull();
  fireEvent.contextMenu(card("Letters"));
  for (const entry of await screen.findAllByRole("menuitem"))
    expect(entry.getAttribute("aria-disabled") === "true").toBe(
      !/^(Copy link|Project settings)/.test(entry.textContent),
    );
});

test("a card that is opened loses the mark that a person set", async () => {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { user, source } = open();
  const isNew = () => own("Letters").queryByLabelText("Something new") !== null;
  const setMark = () =>
    act(async () => {
      await source.markUnread("Letters");
    });
  await setMark();
  expect(isNew()).toBe(true);
  await user.click(card("Letters"));
  act(() => showView({ kind: "missions" }));
  expect(isNew()).toBe(false);
  await user.click(card("Letters"));
  await screen.findByRole("textbox", { name: "Message" });
  await setMark();
  act(() => showView({ kind: "missions" }));
  expect(isNew()).toBe(true);
  hasFocus.mockRestore();
});
