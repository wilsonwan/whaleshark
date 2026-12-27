import { guestHidingText, guestsFeature, type GuestsOutside } from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { openApp, openPage } from "../test/hub-app";
import type { Computer } from "../test/hub";
import { showView } from "../test/app";
import { flush } from "../test/server";
import { createMockSource, session } from "../test/sessions";
import { openGuest } from "./context";
import { closedWay, withGuests } from "./test-guests";

const plain = "5b1f0c9e-3a7d-4e52-8c16-9d0a2b4c6e8f";
const other = "7c2e1d0f-4b8e-4f63-9d27-0e1b3c5d7f90";

beforeEach(() => localStorage.clear());

type Fakes = ReturnType<typeof withGuests>[];

/** The app with the hub Shelf and the computer Desk, and a session on each. */
async function openSessions(prepare?: (computers: Computer[]) => void, isChosen = true) {
  const fakes: Fakes = [];
  const ids = [`000000000001/${plain}`, `000000000002/${other}`] as const;
  const source = createMockSource({
    projects: ids.map((id, index) => ({
      machine: `00000000000${index + 1}`,
      id: `p${index + 1}`,
      name: `Kite ${index + 1}`,
      path: "/code/kite",
      trust: "ask" as const,
    })),
    sessions: ids.map((id, index) =>
      session(id, {
        machine: `00000000000${index + 1}`,
        project: `p${index + 1}`,
        title: `Plan ${index + 1}`,
      }),
    ),
  });
  const app = openApp(
    ["Shelf", "Desk"],
    prepare ?? (([hub, desk]) => fakes.push(withGuests(hub!), withGuests(desk!, { isHub: false }))),
    source,
  );
  await act(flush);
  if (isChosen) await act(async () => app.workspace.hub!.choose(app.computers[0]!.id));
  await act(flush);
  const open = async (index: number) => {
    await act(async () => showView({ kind: "session", id: ids[index]! }));
    await act(flush);
  };
  return { ...app, source, hub: fakes[0]!, desk: fakes[1]!, ids, open };
}

const rowOf = (title: string) =>
  within(screen.getByRole("complementary", { name: "Sidebar" })).getByText(title);

async function shareDialog(title: string) {
  fireEvent.contextMenu(rowOf(title));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Let someone watch…" }));
  return within(await screen.findByRole("dialog", { name: "Let someone watch" }));
}

test("makes a link from the menu of a row with a name and one press, and shows it once", async () => {
  const { user, computers } = await openSessions();
  const dialog = await shareDialog("Plan 1");
  expect(dialog.getByText(guestHidingText)).toBeTruthy();
  expect(dialog.getByText("Opens on Shelf only")).toBeTruthy();
  await user.type(dialog.getByRole("combobox", { name: "Who is it for?" }), "Maren");
  await user.click(dialog.getByRole("button", { name: "Make link" }));
  const made = within(await screen.findByRole("dialog", { name: "Link for Maren" }));
  expect(made.getByText(/#made-up-secret$/)).toBeTruthy();
  expect(made.getByRole("button", { name: "Copy" })).toBeTruthy();
  expect(computers[0]!.of("guests.make")).toMatchObject([
    { session: plain, name: "Maren", scope: "new", lasts: "day" },
  ]);
  await user.click(made.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByText(/#made-up-secret$/)).toBeNull());
});

test("a link taken back elsewhere disappears from the open dialog", async () => {
  const { user, hub, computers } = await openSessions();
  const dialog = await shareDialog("Plan 1");
  await user.type(dialog.getByRole("combobox", { name: "Who is it for?" }), "Maren");
  await user.click(dialog.getByRole("button", { name: "Make link" }));
  const made = within(await screen.findByRole("dialog", { name: "Link for Maren" }));
  expect(made.getByText(/#made-up-secret$/)).toBeTruthy();
  await act(async () => computers[0]!.disconnect());
  expect(made.getByRole("button", { name: "Copy" })).toBeTruthy();
  await act(async () => computers[0]!.connect([guestsFeature]));
  await act(flush);
  act(() => {
    hub.tell({ links: [hub.linkOf(plain, "Maren")] });
    computers[0]!.disconnect();
  });
  expect(made.queryByText(/#made-up-secret$/)).toBeNull();
  expect(made.queryByRole("button", { name: "Copy" })).toBeNull();
  expect(made.getByText("This link has ended.")).toBeTruthy();
});

test("a link without a name is not made", async () => {
  const { user, computers } = await openSessions();
  const dialog = await shareDialog("Plan 1");
  await user.click(dialog.getByRole("button", { name: "Make link" }));
  expect(dialog.getByRole("alert").textContent).toMatch(/^Give a name/);
  expect(computers[0]!.of("guests.make")).toEqual([]);
});

test("a session of another computer is shared in the same way", async () => {
  const { user, computers } = await openSessions();
  const dialog = await shareDialog("Plan 2");
  await user.type(dialog.getByRole("combobox", { name: "Who is it for?" }), "Maren");
  await user.click(dialog.getByRole("button", { name: "The whole conversation" }));
  await user.click(dialog.getByRole("button", { name: "An hour" }));
  await user.click(dialog.getByRole("button", { name: "Make link" }));
  expect(await screen.findByRole("dialog", { name: "Link for Maren" })).toBeTruthy();
  expect(computers[1]!.of("guests.lend")).toMatchObject([
    { session: other, scope: "all", lasts: "hour" },
  ]);
  expect(computers[0]!.of("guests.make")).toMatchObject([{ from: { computer: computers[1]!.id } }]);
});

test("switches guest links on in the dialog, and then asks who it is for", async () => {
  const { user, hub } = await openSessions();
  await act(async () => hub.tell({ on: false }));
  const dialog = await shareDialog("Plan 1");
  expect(dialog.getByText("Guest links are switched off.")).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Switch on" }));
  expect(await dialog.findByRole("combobox", { name: "Who is it for?" })).toBeTruthy();
});

test("leads to the hub's page when there is none, or when a step waits", async () => {
  const { user } = await openSessions(undefined, false);
  const dialog = await shareDialog("Plan 1");
  await user.click(dialog.getByRole("button", { name: "Choose a hub" }));
  expect(await screen.findByRole("group", { name: "Hub" })).toBeTruthy();
});

test("says what waits outside instead of the form", async () => {
  const { user, hub } = await openSessions();
  const text = "Sign in to Tailscale on its page.";
  await act(async () => hub.tell({ outside: { ...closedWay, to: "network", is: "step", text } }));
  const dialog = await shareDialog("Plan 1");
  expect(dialog.getByText(text)).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Go on with it" }));
  expect(await screen.findByRole("switch", { name: "Guest links" })).toBeTruthy();
});

test("servers without guest links show no entry", async () => {
  await openSessions(() => {});
  fireEvent.contextMenu(rowOf("Plan 1"));
  await screen.findByRole("menuitem", { name: /^Archive/ });
  expect(screen.queryByRole("menuitem", { name: /watch…/ })).toBeNull();
});

test("the head of a session lists its guests, and takes a link back at once", async () => {
  const { user, hub, open, computers } = await openSessions();
  await open(0);
  expect(screen.queryByRole("button", { name: /can look in/ })).toBeNull();
  const opened = Date.now() - 5 * 60_000;
  await act(async () =>
    hub.tell({
      links: [
        hub.linkOf(plain, "Maren", { openedAt: opened }),
        hub.linkOf(plain, "Iven"),
        hub.linkOf(other, "Someone else"),
      ],
    }),
  );
  await user.click(screen.getByRole("button", { name: "2 guests can look in" }));
  const list = within(await screen.findByRole("dialog", { name: "Guests" }));
  expect(list.getByText("Opened 5m ago")).toBeTruthy();
  expect(list.getByText("Not opened yet")).toBeTruthy();
  expect(list.queryByText("Someone else")).toBeNull();
  await user.click(list.getByRole("button", { name: "Take back the link of Maren" }));
  expect(computers[0]!.of("guests.stop")).toHaveLength(1);
  await waitFor(() => expect(list.queryByText("Maren")).toBeNull());
  await user.click(list.getByRole("button", { name: "New link for Iven" }));
  expect(await list.findByText(/#made-up-secret$/)).toBeTruthy();
  await act(async () => hub.tell({ links: [] }));
  expect(list.queryByText(/#made-up-secret$/)).toBeNull();
  expect(list.queryByRole("button", { name: "Copy" })).toBeNull();
  expect(list.getByText("This link has ended.")).toBeTruthy();
});

test("the row and the head say when somebody watches now", async () => {
  const { hub, open, user } = await openSessions();
  await open(0);
  expect(screen.queryByRole("button", { description: /A guest watches now/ })).toBeNull();
  await act(async () => hub.tell({ links: [hub.linkOf(plain, "Maren", { watching: 1 })] }));
  expect(screen.getByRole("button", { description: /A guest watches now/ })).toBeTruthy();
  const eye = screen.getByRole("button", { name: "1 guest can look in, watching now" });
  expect(eye.dataset["watched"]).toBe("true");
  expect(eye.classList).toContain("text-working");
  await user.click(eye);
  expect((await screen.findByText("Watching now")).classList).toContain("text-working");
  act(() => showView({ kind: "project", id: "p1" }));
  expect((await screen.findByTitle("A guest watches now")).classList).toContain("text-working");
});

test("a notice about a guest opens the session with its guests", async () => {
  const { hub, open, source, workspace } = await openSessions();
  await open(1);
  const link = hub.linkOf(plain, "Maren");
  await act(async () => hub.tell({ links: [link] }));
  await act(async () => openGuest(source, workspace.guests, link.id));
  const list = within(await screen.findByRole("dialog", { name: "Guests" }));
  expect(list.getByText("Maren")).toBeTruthy();
});

async function openSettings(outside: Partial<GuestsOutside> = {}, features?: string[]) {
  const fakes: Fakes = [];
  const app = await openPage("hub", "Hub", ["Shelf"], ([hub]) =>
    fakes.push(withGuests(hub!, features && { features })),
  );
  const [hub] = fakes;
  await act(async () => app.workspace.hub!.choose(app.computers[0]!.id));
  await act(async () => hub!.tell({ outside: { ...closedWay, ...outside } }));
  await app.user.click(app.page.getByRole("button", { name: "Guest links" }));
  return { ...app, hub: hub! };
}

async function renewInSettings() {
  const { user, page, hub } = await openSettings();
  await act(async () => hub.tell({ links: [hub.linkOf(plain, "Maren")] }));
  await user.click(page.getByRole("button", { name: "New link for Maren" }));
  expect(await page.findByText(/#made-up-secret$/)).toBeTruthy();
  return { page, hub };
}

test("settings keep the ended message when the last renewed link is taken back", async () => {
  const { page, hub } = await renewInSettings();
  await act(async () => hub.tell({ links: [] }));
  expect(page.getByText("This link has ended.")).toBeTruthy();
});

test("switching off elsewhere ends the renewed link in settings", async () => {
  const { page, hub } = await renewInSettings();
  await act(async () => hub.tell({ on: false }));
  expect(page.getByText("This link has ended.")).toBeTruthy();
  expect(page.queryByRole("button", { name: "New link for Maren" })).toBeNull();
  expect(page.queryByRole("radiogroup", { name: "Who can open them" })).toBeNull();
  await act(async () => hub.tell({ links: [] }));
  expect(page.queryByText(/#made-up-secret$/)).toBeNull();
  expect(page.queryByRole("button", { name: "Copy" })).toBeNull();
  expect(page.getByText("This link has ended.")).toBeTruthy();
});

test("shows nothing but the switch while guest links are off", async () => {
  const { user, page, hub } = await openSettings();
  await act(async () => hub.tell({ on: false }));
  const toggle = page.getByRole("switch", { name: "Guest links" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(page.queryByRole("radiogroup", { name: "Who can open them" })).toBeNull();
  await user.click(toggle);
  expect(await page.findByRole("radiogroup", { name: "Who can open them" })).toBeTruthy();
  expect(page.getByRole("radio", { name: "On Shelf" })).toBeTruthy();
});

test("explains what is fetched and joined before the first time, and only then", async () => {
  const { user, page, hub, computers } = await openSettings();
  await user.click(page.getByRole("radio", { name: "Anyone with the link" }));
  expect(
    page.getByText(/^A small program of about 7 MB is then fetched to Shelf\..*Strangers can then/),
  ).toBeTruthy();
  expect(computers[0]!.of("guests.outside")).toEqual([]);
  await user.click(page.getByRole("button", { name: "Go on" }));
  expect(computers[0]!.of("guests.outside")).toMatchObject([{ to: "anyone", forget: false }]);
  await act(async () => hub.tell({ outside: { ...closedWay, to: "anyone", signedIn: true } }));
  await user.click(page.getByRole("radio", { name: "My Tailscale network" }));
  expect(computers[0]!.of("guests.outside")).toHaveLength(2);
  expect(page.queryByRole("button", { name: "Go on" })).toBeNull();
});

test("a step leads to the page of Tailscale", async () => {
  const link = "https://login.tailscale.com/a/made-up";
  const text = "Sign in to Tailscale.";
  const { page } = await openSettings({ to: "network", is: "step", text, link });
  expect(page.getByText(text).dataset["way"]).toBe("step");
  expect(page.getByRole("link", { name: /Open Tailscale/ }).getAttribute("href")).toBe(link);
});

test("asks about the public name, and agrees to exactly that name", async () => {
  const confirm = "shelf.made-up.ts.net";
  const text = "Guests will open this address.";
  const { user, page, computers } = await openSettings({ to: "anyone", is: "step", text, confirm });
  expect(page.getByText(confirm)).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Use this name" }));
  expect(computers[0]!.of("guests.outside")).toMatchObject([{ to: "anyone", name: confirm }]);
});

test("shows the name when it is open, what stopped it, and what the person should know", async () => {
  const name = "shelf.made-up.ts.net";
  const notes = [
    { text: "The sign-in ends in 5 days.", act: true },
    { text: "Tailscale limits how much goes through.", act: false },
  ];
  const { user, page, hub, computers } = await openSettings({
    to: "anyone",
    is: "on",
    name,
    notes,
    signedIn: true,
  });
  expect(page.getByText(`Open at ${name}`).className).toContain("text-done");
  expect(page.getByText(notes[0]!.text).className).toContain("text-appr-badge-fg");
  expect(page.getByText(notes[1]!.text).className).toContain("text-muted");
  const text = "The program ended again and again.";
  await act(async () =>
    hub.tell({ outside: { ...closedWay, to: "anyone", is: "stopped", text, signedIn: true } }),
  );
  expect(page.getByText(text).className).toContain("text-error");
  await user.click(page.getByRole("button", { name: "Try again" }));
  expect(computers[0]!.of("guests.lookAgain")).toHaveLength(1);
});

test("signing out asks once, and only somebody signed in can", async () => {
  const { user, page, hub, computers } = await openSettings({ signedIn: true });
  await act(async () => hub.tell({ links: [hub.linkOf(plain, "Maren")] }));
  expect(page.getByText("Maren")).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Tailscale" }));
  expect(page.getByText("Signed in on Shelf")).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Sign out of Tailscale" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Sign out of Tailscale?" }));
  expect(
    dialog.getByText(/^Every guest link ends now\. Webhooks are switched off too\./),
  ).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Sign out" }));
  expect(computers[0]!.of("guests.outside")).toMatchObject([{ to: "here", forget: true }]);
  await waitFor(() =>
    expect(page.queryByRole("button", { name: "Sign out of Tailscale" })).toBeNull(),
  );
});

test("a hub that cannot let guests in from outside offers no choice", async () => {
  const { page, hub } = await openSettings({}, [guestsFeature]);
  const { outside: _, ...rest } = hub.state();
  await act(async () => hub.tell({ ...rest, outside: undefined }));
  expect(page.getByRole("switch", { name: "Guest links" })).toBeTruthy();
  expect(page.queryByRole("radiogroup", { name: "Who can open them" })).toBeNull();
});

test("Tailscale shows the computer and keeps sign-out available with links off", async () => {
  const { user, page, hub } = await openSettings();
  await user.click(page.getByRole("button", { name: "Tailscale" }));
  expect(page.getByText("Signed out on Shelf")).toBeTruthy();
  expect(page.getByText(/^Guest links and webhooks use this sign-in\./)).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Sign in to Tailscale" }));
  expect(page.getByText("Guest links will open on your Tailscale network.")).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Go on" }));
  await act(async () => hub.tell({ on: false, outside: { ...closedWay, signedIn: true } }));
  expect(page.getByText("Signed in on Shelf")).toBeTruthy();
  expect(page.getByRole("button", { name: "Sign out of Tailscale" })).toBeTruthy();
});
