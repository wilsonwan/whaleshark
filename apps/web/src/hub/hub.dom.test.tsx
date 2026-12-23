import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { ownKept, writeSavedSetting } from "../saved-settings";
import { createWorkspace, openSettings, renderApp } from "../test/app";
import { fakeMachines } from "../test/machines";
import { flush } from "../test/server";
import { categoriesOn } from "../settings/pages";
import { idOf, testComputer, wayTo } from "./test-hub";

beforeEach(() => localStorage.clear());

/** The app with its connections, on the page Hub. */
async function openHub(names: readonly string[], isLocal = false) {
  const computers = names.map((name, index) => testComputer(index + 1, name, isLocal && !index));
  const machines = fakeMachines(computers.map((one) => one.summary()));
  const list = () => machines.set(computers.map((one) => one.summary()));
  const part = {
    ...machines.part,
    server: (id: string) => computers.find(({ connection }) => connection === id)!.server,
    trustedWay: async (id: string) =>
      wayTo(computers.findIndex(({ connection }) => connection === id) + 1),
  };
  const stop = ownKept.onChange(() => {
    const hub = (ownKept.get("hub.computer")?.value ?? null) as string | null;
    for (const one of computers) one.hears(hub);
  });
  const workspace = createWorkspace({
    server: part.server(computers[0]!.connection),
    machines: part,
  });
  const { user } = renderApp({ workspace, desktop: { machines: part } });
  await act(async () => openSettings("hub"));
  const page = within(await screen.findByRole("dialog", { name: "Hub" }));
  await act(flush);
  return { user, page, computers, stop, list };
}

const row = (name: string) => within(screen.getByRole("group", { name }));

test("the page comes right after Connections", () => {
  const pages = categoriesOn("linux").flatMap((category) => category.pages.map(({ id }) => id));
  expect(pages[pages.indexOf("connections") + 1]).toBe("hub");
});

test("suggests one that stays on, and says what is wrong with another before it is chosen", async () => {
  const { page, computers } = await openHub(["Desk", "Lamp", "Shelf"]);
  await act(async () => {
    computers[0]!.tell({ stays: "sleeps" });
    computers[1]!.tell({ stays: "on", closed: "Other computers cannot join a hub there yet." });
  });
  const names = page.getAllByRole("group").map((one) => one.getAttribute("aria-label"));
  expect(names).toEqual(["Shelf", "Desk", "Lamp"]);
  expect(row("Shelf").getByText("Suggested")).toBeTruthy();
  expect(row("Shelf").getByText("Stays on")).toBeTruthy();
  expect(row("Desk").getByText(/^Likely to sleep or be turned off/)).toBeTruthy();
  expect(row("Lamp").getByText(/^Works only for its own notices\. Other computers/)).toBeTruthy();
  expect(page.queryByRole("button", { name: "Turn off the hub" })).toBeNull();
});

test("choosing one joins the others, and turning it off asks first", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  expect(await page.findByRole("heading", { name: "Shelf is the hub" })).toBeTruthy();
  expect(await row("Desk").findByText("Reaches the hub")).toBeTruthy();
  expect(page.queryByRole("heading", { name: "Choose the hub" })).toBeNull();

  await user.click(page.getByRole("button", { name: "Turn off the hub" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Turn off the hub on all your devices?" }),
  );
  expect(computers[0]!.hub().hub).toBe(idOf(1));
  await user.click(dialog.getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(computers.map((one) => one.hub().hub)).toEqual([null, null]));
  expect(await screen.findByRole("heading", { name: "Choose the hub" })).toBeTruthy();
  expect(screen.queryByText("Still to clean up")).toBeNull();
});

test("asks about a hub that another device chose, by its name", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await act(async () =>
    ownKept.write("hub.computer", idOf(1), { at: 5, count: 0, by: "another-device" }),
  );
  expect(page.getByRole("heading", { name: "Shelf is chosen as the hub" })).toBeTruthy();
  expect(computers[1]!.of("hub.key")).toEqual([]);
  await user.click(page.getByRole("button", { name: "Use it in this app" }));
  expect(await row("Desk").findByText("Reaches the hub")).toBeTruthy();
});

test("a hub that this app has no connection to cannot be confirmed here", async () => {
  const { page } = await openHub(["Shelf"]);
  await act(async () =>
    ownKept.write("hub.computer", idOf(7), { at: 5, count: 0, by: "another-device" }),
  );
  expect(page.getByRole("heading", { name: "Another computer is chosen as the hub" })).toBeTruthy();
  expect(page.queryByRole("button", { name: "Use it in this app" })).toBeNull();
  expect(page.getByRole("button", { name: "Open Connections" })).toBeTruthy();
});

test("removes a computer after a question, and adds it again", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await user.click(await page.findByRole("button", { name: "Remove Desk from the hub" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Remove Desk from the hub?" }));
  await user.click(dialog.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(computers[0]!.hub().members).toEqual([]));
  expect(await screen.findByRole("heading", { name: "Removed" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Add Desk to the hub" }));
  expect(await row("Desk").findByText("Reaches the hub")).toBeTruthy();
  expect(computers[0]!.hub().removed).toEqual([]);
});

test("says why a computer cannot reach the hub, with what helps", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await row("Desk").findByText("Reaches the hub");
  const { key } = computers[1]!.hub().link!;
  computers[1]!.answers["hub.join"] = () => ({});
  await act(async () =>
    computers[1]!.tell({
      link: {
        key: key!,
        state: "failed",
        message: "Desk cannot reach Shelf at 192.0.2.1.",
        command: "tailscale up",
      },
    }),
  );
  expect(row("Desk").getByText("Cannot reach the hub")).toBeTruthy();
  expect(page.getByText("Desk cannot reach Shelf at 192.0.2.1.")).toBeTruthy();
  expect(page.getByText("tailscale up")).toBeTruthy();
  const before = computers[1]!.of("hub.join").length;
  await user.click(page.getByRole("button", { name: "Try again with Desk" }));
  await waitFor(() => expect(computers[1]!.of("hub.join")).toHaveLength(before + 1));
});

test("offers only the switch while this app shares no settings", async () => {
  writeSavedSetting("sameEverywhere", false);
  const { user, page } = await openHub(["Shelf"]);
  expect(page.queryByRole("heading", { name: "Choose the hub" })).toBeNull();
  await user.click(page.getByRole("switch", { name: "Same settings on all my devices" }));
  expect(await page.findByRole("heading", { name: "Choose the hub" })).toBeTruthy();
});
