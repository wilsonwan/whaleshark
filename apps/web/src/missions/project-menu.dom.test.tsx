import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { currentView, getHistory, renderApp } from "../test/app";
import { friendsSource, missionId } from "../test/missions";
import { failed } from "../sessions";
import { connectedState } from "../test/server";
import { useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

const title = "First release for friends";
const sidebar = () => within(screen.getByRole("navigation", { name: "Projects" }));
const header = () => within(document.querySelector<HTMLElement>("[data-page-title]")!);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const names = () =>
  screen
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("aria-label") ?? item.children[1]!.textContent);
const field = () =>
  header().getByRole<HTMLInputElement>("textbox", { name: "Name of the project" });

async function open(source = friendsSource()) {
  const app = renderApp({ source });
  const { user } = app;
  await user.click(sidebar().getByRole("button", { name: title }));
  const menu = async () => {
    await user.click(button("Project menu"));
    const shown = await screen.findByRole("menu");
    await vi.waitFor(() => expect(document.activeElement).toBe(shown));
  };
  const key = async (letter: string) => {
    await menu();
    await user.keyboard(letter);
  };
  const coordinator = () => source.getState()!.sessions.find(({ id }) => id === "chat")!;
  const mission = async () =>
    (await source.missions!.call("missions.get", { id: missionId })).mission;
  return { ...app, source, menu, key, coordinator, mission };
}

test("the menu has the items of the chat first, and an archived project only three of its own", async () => {
  const { user, menu, key } = await open();
  await menu();
  expect(names()).toEqual([
    "Your messages",
    "Find in conversation",
    "Pin",
    "Mark as unread",
    "Copy link",
    "Rename",
    "Icon and colour",
    "Project settings",
    "Notifications",
    "Pause",
    "Archive the project",
  ]);
  await user.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.activeElement).toBe(button("Project menu")));
  await key("a");
  await user.click(await screen.findByRole("button", { name: "Archive" }));
  await screen.findByText("This project is archived.");
  await menu();
  expect(names()).toEqual([
    "Your messages",
    "Find in conversation",
    "Copy link",
    "Project settings",
    "Notifications",
    "Bring back",
  ]);
  await user.keyboard("p");
  expect(screen.getByRole("menu")).toBeTruthy();
  await user.keyboard("a");
  await waitFor(() => expect(screen.queryByText("This project is archived.")).toBeNull());
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a letter pins, unpins and marks as unread", async () => {
  const { key, coordinator } = await open();
  await key("p");
  expect(coordinator().pinnedAt).not.toBeNull();
  await key("P");
  expect(coordinator().pinnedAt).toBeNull();
  await key("u");
  expect(coordinator().unread).toBe(true);
});

test("a failed pin goes back and says why", async () => {
  const source = friendsSource();
  let answer: (outcome: Awaited<ReturnType<typeof source.pin>>) => void = () => {};
  vi.spyOn(source, "pin").mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  const { user, key, menu } = await open(source);
  await key("p");
  await menu();
  expect(names()).toContain("Unpin");
  expect(screen.getByRole("menuitem", { name: "Unpin" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await user.keyboard("p{Escape}");
  expect(source.pin).toHaveBeenCalledOnce();
  await act(async () => answer(failed("The disk is full.")));
  expect(screen.getByText("The disk is full.").closest("[role=alert]")).not.toBeNull();
  await menu();
  expect(names()).toContain("Pin");
});

test("archiving asks first, and Cancel changes nothing", async () => {
  const { user, key, source, mission } = await open();
  const call = vi.spyOn(source.missions!, "call");
  await key("a");
  const question = await screen.findByRole("dialog", { name: `Archive “${title}”?` });
  expect(question.textContent).toMatch(/cut off.*automations do not run.*Nothing is deleted/);
  await vi.waitFor(() => expect(document.activeElement).toBe(button("Archive")));
  await user.click(button("Cancel"));
  await vi.waitFor(() => expect(document.activeElement).toBe(button("Project menu")));
  expect(call).not.toHaveBeenCalledWith("missions.archive", expect.anything());
  await key("a");
  await user.click(await screen.findByRole("button", { name: "Archive" }));
  expect(await screen.findByText("This project is archived.")).toBeTruthy();
  expect((await mission()).archivedAt).not.toBeNull();
  expect(currentView(getHistory())).toMatchObject({ kind: "mission", id: missionId });
});

test("the name in the header is a field that saves on Enter and gives up on Escape", async () => {
  const { user, mission, key } = await open();
  await user.click(header().getByRole("button", { name: title }));
  expect(field().selectionEnd! - field().selectionStart!).toBe(title.length);
  await user.keyboard("Second release{Escape}");
  expect(document.activeElement).toBe(header().getByRole("button", { name: title }));
  await key("r");
  await vi.waitFor(() => expect(document.activeElement).toBe(field()));
  await user.clear(field());
  await user.keyboard("{Enter}");
  expect((await mission()).title).toBe(title);
  await key("r");
  await user.keyboard("Second release{Enter}");
  expect(await header().findByRole("button", { name: "Second release" })).toBeTruthy();
  expect((await mission()).title).toBe("Second release");
  await user.click(header().getByRole("button", { name: "Second release" }));
  await user.paste("x".repeat(120));
  expect(field().value).toHaveLength(100);
});

test("a name that changed elsewhere keeps what was typed and shows the new one", async () => {
  const { user, source, mission } = await open();
  await user.click(header().getByRole("button", { name: title }));
  await user.clear(field());
  await user.keyboard("Mine");
  await act(async () => {
    await source.missions!.call("missions.update", { id: missionId, title: "Theirs" });
  });
  await user.keyboard("{Enter}");
  expect(await header().findByText("Now “Theirs”")).toBeTruthy();
  expect(field().value).toBe("Mine");
  expect((await mission()).title).toBe("Theirs");
  await user.keyboard("{Enter}");
  expect(await header().findByRole("button", { name: "Mine" })).toBeTruthy();
});

test("the dialog and the look open from the menu and give the focus back", async () => {
  const { user, key, menu } = await open();
  await key("s");
  expect(await screen.findByRole("dialog", { name: "Project settings" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.activeElement).toBe(button("Project menu")));
  await menu();
  await user.click(screen.getByRole("menuitem", { name: "Icon and colour" }));
  const look = await screen.findByRole("dialog", { name: "Icon and colour" });
  await waitFor(() => expect(look.contains(document.activeElement)).toBe(true));
  await user.click(within(look).getByRole("button", { name: "Pink" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(currentView(getHistory()).kind).toBe("mission");
});

test("while the computer is away the entries are off and the name is only text", async () => {
  const { user, source, menu } = await open();
  act(() =>
    source.missions!.sync({
      source: "server",
      live: false,
      machine: null,
      tooOld: false,
      state: { ...connectedState(0), state: "lost" } as never,
    }),
  );
  expect(header().queryByRole("button")).toBeNull();
  expect(header().getByText(title)).toBeTruthy();
  await menu();
  for (const item of screen.getAllByRole("menuitem").slice(1))
    expect(item.getAttribute("aria-disabled") === "true").toBe(
      !/^(Copy link|Project settings)/.test(item.textContent),
    );
  await user.keyboard("a");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("c");
  await waitFor(() => expect(copyEntry().textContent).toBe("CopiedC"));
  expect(await navigator.clipboard.readText()).toBe(link);
});

const link = `whaleshark://project/${missionId}`;
const copyEntry = () => screen.getByRole("menuitem", { name: "Copy link" });

test("the link is copied as text, and the menu stays open and says so once", async () => {
  const { user, menu, key } = await open();
  await key("c");
  const said = within(copyEntry()).getByRole("status");
  await waitFor(() => expect(said.textContent).toBe("Copied"));
  expect(await navigator.clipboard.readText()).toBe(link);
  expect(screen.getAllByText("Copied")).toHaveLength(1);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await menu();
  expect(copyEntry().textContent).toBe("Copy linkC");
});

test("the link of an archived project is copied too", async () => {
  const source = friendsSource();
  const { user, menu } = await open(source);
  await act(() => source.missions!.call("missions.archive", { id: missionId, archived: true }));
  await menu();
  await user.click(copyEntry());
  await waitFor(() => expect(copyEntry().textContent).toBe("CopiedC"));
  expect(await navigator.clipboard.readText()).toBe(link);
});

test.each(["refused", "missing"])(
  "a clipboard that is %s closes the menu and says why",
  async (how) => {
    const { key, menu } = await open();
    const own = Object.getOwnPropertyDescriptor(navigator, "clipboard")!;
    const value =
      how === "missing" ? undefined : { writeText: () => Promise.reject(new Error("Denied")) };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value });
    onTestFinished(() => void Object.defineProperty(navigator, "clipboard", own));
    await key("c");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(screen.getByText("Could not copy the link.").closest("[role=alert]")).not.toBeNull();
    expect(document.activeElement).toBe(button("Project menu"));
    await menu();
    expect(copyEntry().textContent).toBe("Copy linkC");
  },
);
