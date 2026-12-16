import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { goBack } from "../history/history";
import { renderApp } from "../test/app";
import { sidebarEntriesKey } from "./sidebar-entries";

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });
const pages = () =>
  within(screen.getByRole("navigation", { name: "Pages" }))
    .getAllByRole("button")
    .map((button) => button.textContent);

test("Bots opens a page that says it is coming soon, and Back leaves it", async () => {
  const { user } = renderApp();
  await user.click(within(sidebar()).getByRole("button", { name: "Bots" }));
  const page = screen.getByRole("region", { name: "Bots" });
  expect(within(page).getByRole("heading", { level: 1 }).textContent).toBe("Bots");
  expect(within(page).getByText("Coming soon")).toBeTruthy();
  act(() => goBack());
  expect(screen.queryByRole("region", { name: "Bots" })).toBeNull();
});

test("the entries follow the order and the switches in Settings, and are kept", async () => {
  const { user } = renderApp();
  expect(pages()).toEqual(["Forge", "Bots", "Automations"]);
  await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
  const group = within(await screen.findByRole("dialog", { name: "General" })).getByRole("group", {
    name: "Entries at the top",
  });
  const up = within(group).getByRole("button", { name: "Move Forge up" });
  expect(up.getAttribute("aria-disabled")).toBe("true");
  await user.click(within(group).getByRole("button", { name: "Move Automations up" }));
  expect(
    within(group)
      .getAllByRole("switch")
      .map((entry) => entry.getAttribute("aria-label")),
  ).toEqual(["Show Forge", "Show Automations", "Show Bots"]);
  expect(document.activeElement).toBe(
    within(group).getByRole("button", { name: "Move Automations up" }),
  );
  await user.click(within(group).getByRole("switch", { name: "Show Bots" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(pages()).toEqual(["Forge", "Automations"]);
  expect(JSON.parse(localStorage.getItem(sidebarEntriesKey)!)).toEqual([
    { id: "forge", shown: true },
    { id: "automations", shown: true },
    { id: "bots", shown: false },
  ]);
});

test("with every entry hidden the list of pages goes, and Sessions stays", () => {
  localStorage.setItem(
    sidebarEntriesKey,
    JSON.stringify(["forge", "bots", "automations"].map((id) => ({ id, shown: false }))),
  );
  renderApp();
  expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  expect(within(sidebar()).getByRole("button", { name: "Search" })).toBeTruthy();
});
