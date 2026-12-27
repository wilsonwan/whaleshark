import { hubFeature, otherComputersFeature } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { ownKept, writeSavedSetting } from "../saved-settings";
import { setWindowSize } from "../test/app";
import { openPage } from "../test/hub-app";
import { idOf } from "../test/hub";

const openHub = (names: readonly string[]) => openPage("hub", "Hub", names);

beforeEach(() => localStorage.clear());

const row = (name: string) => within(screen.getByRole("group", { name }));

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
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  expect(await page.findByRole("heading", { name: "Shelf is the hub" })).toBeTruthy();
  expect(await row("Desk").findByText("Member · Reached")).toBeTruthy();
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
    ownKept.write("hub.computer", idOf(1), { at: 5, count: 0, by: `server-${idOf(2)}` }),
  );
  expect(page.getByRole("heading", { name: "Shelf is chosen as the hub" })).toBeTruthy();
  expect(page.getByText(/^Desk · This app/)).toBeTruthy();
  expect(computers[1]!.of("hub.key")).toEqual([]);
  await user.click(page.getByRole("button", { name: "Use it in this app" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  expect(await row("Desk").findByText("Member · Reached")).toBeTruthy();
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
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  await user.click(await page.findByRole("button", { name: "Manage Desk" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Remove Desk from the hub?" }));
  await user.click(dialog.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(computers[0]!.hub().members).toEqual([]));
  expect(await screen.findByRole("heading", { name: "Removed" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Add Desk to the hub" }));
  expect(await row("Desk").findByText("Member · Reached")).toBeTruthy();
  expect(computers[0]!.hub().removed).toEqual([]);
});

test("says why a computer cannot reach the hub, with what helps", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  await row("Desk").findByText("Member · Reached");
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
  expect(row("Desk").getByText("Member · Cannot reach the hub")).toBeTruthy();
  expect(page.getByText("Desk cannot reach Shelf at 192.0.2.1.")).toBeTruthy();
  expect(page.getByText("tailscale up")).toBeTruthy();
  const before = computers[1]!.of("hub.join").length;
  await user.click(page.getByRole("button", { name: "Try again with Desk" }));
  await waitFor(() => expect(computers[1]!.of("hub.join")).toHaveLength(before + 1));
});

test("says that a computer waits while the hub takes no connections, not that it failed", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk", "Lamp"]);
  computers[0]!.answers["hub.admit"] = () => ({
    state: "failed",
    message: "Wait a minute, then try again.",
    waitMs: 60_000,
  });
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  expect(await row("Desk").findByText(/^Waiting for the hub\./)).toBeTruthy();
  expect(page.queryByText(/then try again|Could not join/)).toBeNull();
  expect(page.queryByRole("button", { name: "Try again with Desk" })).toBeNull();

  const { key } = computers[2]!.hub().link!;
  await act(async () =>
    computers[2]!.tell({ link: { key: key!, state: "new", message: "It tries again by itself." } }),
  );
  expect(row("Lamp").getByText(/^Waiting for the hub\./)).toBeTruthy();
});

test("offers only the switch while this app shares no settings", async () => {
  writeSavedSetting("sameEverywhere", false);
  const { user, page } = await openHub(["Shelf"]);
  expect(page.queryByRole("heading", { name: "Choose the hub" })).toBeNull();
  await user.click(page.getByRole("switch", { name: "Same settings on all my devices" }));
  expect(await page.findByRole("heading", { name: "Choose the hub" })).toBeTruthy();
});

test("says what a hub with MCP servers sees, and names an earlier one that ran some", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await user.click(page.getByRole("button", { name: "What the hub can see" }));
  expect(page.getByText(/whoever controls it can approve a device/)).toBeTruthy();
  expect(
    page.getByText(/^If you run MCP servers on the hub, the hub can see what your agents/),
  ).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Back to Hub" }));
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  await row("Desk").findByText("Member · Reached");
  await act(async () => computers[1]!.tell({ mcpBefore: ["n1", "n2"] }));
  const before = within(page.getByRole("region", { name: "MCP servers on Desk" }));
  expect(before.getByText(/^2 MCP servers ran there for your other computers/)).toBeTruthy();
  await user.click(before.getByRole("button", { name: "Show them" }));
  expect(await screen.findByRole("group", { name: "MCP servers" })).toBeTruthy();
});

test("one switch reaches the computers through the hub, and one of them can be left out", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  await row("Desk").findByText("Member · Reached");
  const reach = page.getByRole("switch", { name: "Reach my computers through the hub" });
  expect(page.queryByRole("switch", { name: "Desk" })).toBeNull();
  expect(
    page.getByText("The SSH server of each computer can then be reached from the hub"),
  ).toBeTruthy();
  await user.click(reach);
  const desk = await page.findByRole("switch", { name: "Desk" });
  await waitFor(() => expect(computers[1]!.of("hub.reach")).toHaveLength(1), { timeout: 3000 });
  await act(async () => computers[0]!.tell({ reach: { on: true, computers: [idOf(2)] } }));
  expect(page.getByText("Can be reached through the hub")).toBeTruthy();
  await user.click(desk);
  expect(page.getByText("Left out")).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: /sure|Reach/ })).toBeNull();
});

test("asks once before it ends a connection that this app has through the hub", async () => {
  const { user, page, computers, list } = await openHub(["Shelf", "Desk", "Lamp"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  const reach = page.getByRole("switch", { name: "Reach my computers through the hub" });
  await user.click(reach);
  await page.findByRole("switch", { name: "Desk" });
  await act(async () => {
    computers[1]!.connectThroughHub();
    list();
  });
  const asked = async (name: string) => within(await screen.findByRole("dialog", { name }));
  const isOn = (name: string) =>
    page.getByRole("switch", { name }).getAttribute("aria-checked") === "true";

  await user.click(page.getByRole("switch", { name: "Lamp" }));
  expect(isOn("Lamp")).toBe(false);
  expect(screen.queryByRole("dialog", { name: "Leave out Lamp?" })).toBeNull();
  await user.click(page.getByRole("switch", { name: "Desk" }));
  const one = await asked("Leave out Desk?");
  expect(
    one.getByText(
      "You are connected to Desk through the hub. This ends that connection, and you can switch it on again only when this app reaches Desk directly.",
    ),
  ).toBeTruthy();
  await user.click(one.getByRole("button", { name: "Cancel" }));
  expect(isOn("Desk")).toBe(true);

  await act(async () => {
    computers[2]!.connectThroughHub();
    list();
  });
  await user.click(page.getByRole("button", { name: "Choose another computer" }));
  await user.click(page.getByRole("button", { name: "Choose Lamp" }));
  const other = await asked("Choose Lamp as the hub?");
  expect(other.getByText(/^You are connected to Desk and Lamp through the hub\./)).toBeTruthy();
  await user.click(other.getByRole("button", { name: "Cancel" }));
  expect(computers[0]!.hub().hub).toBe(idOf(1));

  await user.click(page.getByRole("button", { name: "Turn off the hub" }));
  const off = await asked("Turn off the hub on all your devices?");
  expect(off.getByText(/only when this app reaches Desk and Lamp directly\.$/)).toBeTruthy();
  await user.click(off.getByRole("button", { name: "Cancel" }));

  await user.click(reach);
  const all = await asked("Switch this off?");
  expect(
    all.getByText(/This ends those connections, and you can switch it on again only when/),
  ).toBeTruthy();
  expect(reach.getAttribute("aria-checked")).toBe("true");
  await user.click(all.getByRole("button", { name: "Switch off" }));
  expect(isOn("Reach my computers through the hub")).toBe(false);
  expect(page.queryByRole("switch", { name: "Desk" })).toBeNull();
});

test("asks before it uses a way that another device switched on", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await act(async () => {
    ownKept.write("hub.reach", true, { at: 5, count: 0, by: "another-device" });
    ownKept.write("hub.computer", idOf(1), { at: 5, count: 0, by: "another-device" });
  });
  expect(page.getByText(/^It also leads your devices to your computers/)).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Use it in this app" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  expect(await page.findByRole("switch", { name: "Desk" })).toBeTruthy();
  await act(async () =>
    ownKept.write("hub.reach", false, { at: 6, count: 0, by: "another-device" }),
  );
  expect(page.queryByRole("switch", { name: "Desk" })).toBeNull();
  await act(async () =>
    ownKept.write("hub.reach", true, { at: 7, count: 0, by: "another-device" }),
  );
  expect(page.queryByRole("switch", { name: "Desk" })).toBeNull();
  await user.click(page.getByRole("button", { name: "Use it in this app" }));
  expect(await page.findByRole("switch", { name: "Desk" })).toBeTruthy();
  expect(computers[1]!.of("hub.reach")).not.toContainEqual({ hub: idOf(1), on: false });
});

test("a hub with an earlier version says that it is too old", async () => {
  const { user, page, computers } = await openHub(["Shelf", "Desk"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await user.click(await page.findByRole("button", { name: "Computers on the hub" }));
  await act(async () => computers[0]!.connect([hubFeature, otherComputersFeature]));
  const reach = page.getByRole("switch", { name: "Reach my computers through the hub" });
  expect(reach.getAttribute("aria-disabled")).toBe("true");
  expect(page.getByText("The server on the hub is too old for this")).toBeTruthy();
});

test("the local switch leaves the shared choice in place", async () => {
  const { user, page } = await openHub(["Shelf", "Desk"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  expect(page.queryByRole("button", { name: "Manage Desk" })).toBeNull();
  await user.click(page.getByRole("button", { name: "Notices" }));
  expect(await page.findByRole("button", { name: "Manage Desk" })).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Back to Hub" }));
  await user.click(page.getByRole("switch", { name: "Use it in this app" }));
  expect(ownKept.get("hub.computer")?.value).toBe(idOf(1));
  expect(page.getByRole("button", { name: "Use it in this app" })).toBeTruthy();
});

test("a chosen hub still explains why others cannot join", async () => {
  const { user, page, computers } = await openHub(["Shelf"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await page.findByRole("button", { name: "Computers on the hub" });
  await act(async () => {
    computers[0]!.tell({ closed: "Other computers cannot join here." });
  });
  expect(
    page.getByText("Works only for its own notices. Other computers cannot join here."),
  ).toBeTruthy();
});

test("turning off sharing keeps the hub controls", async () => {
  const { user, page } = await openHub(["Shelf"]);
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  await page.findByRole("button", { name: "Computers on the hub" });
  await act(async () => {
    writeSavedSetting("sameEverywhere", false);
  });
  expect(page.getByRole("button", { name: "Turn off the hub" })).toBeTruthy();
});

test.each([
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
])("Hub pages stay in the main area at %i × %i", async (width, height) => {
  const { user, page } = await openHub(["Shelf", "Desk"]);
  act(() => setWindowSize(width, height));
  await user.click(page.getByRole("button", { name: "Choose Shelf" }));
  const main = within(screen.getByRole("main"));
  for (const name of [
    "Computers on the hub",
    "Notices",
    "Guest links",
    "Tailscale",
    "What the hub can see",
  ]) {
    await user.click(await main.findByRole("button", { name }));
    const detail = within(await main.findByRole("group", { name }));
    expect(detail.getByRole("heading", { name, level: 2 })).toBeTruthy();
    expect(detail.getByRole("navigation", { name: "Settings pages" })).toBeTruthy();
    await user.click(detail.getByRole("button", { name: "Back to Hub" }));
    await waitFor(() => expect(document.activeElement).toBe(main.getByRole("button", { name })));
  }
});
