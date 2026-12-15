import { screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { renderApp } from "../test/app";
import { createWorkspace } from "./workspace";

const build = "000000000001";
const owners = () =>
  new Set(
    [...document.querySelectorAll("[data-row-id]")].map(
      (row) => row.getAttribute("data-row-id")!.split("/")[0],
    ),
  );
const notice = () => screen.queryByRole("group", { name: "Sessions shown" });

async function search(user: ReturnType<typeof renderApp>["user"], query: string) {
  await user.keyboard("{Control>}k{/Control}");
  const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
  await waitFor(() => expect(document.activeElement).toBe(palette.getByRole("combobox")));
  await user.keyboard(query);
  return palette
    .queryAllByRole("option", { name: /^Show sessions from/ })
    .map((option) => option.textContent);
}

test("the palette limits the sidebar to one connection, and the sidebar says so and ends it", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await waitFor(() => expect(workspace.source.getState()?.machines).toHaveLength(3));
  expect(notice()).toBeNull();
  const everyone = owners();
  expect(await search(user, "show sessions from")).toEqual([
    "Show sessions from workstation",
    "Show sessions from build-linux",
    "Show sessions from vps-eu",
  ]);
  await user.click(screen.getByRole("option", { name: "Show sessions from build-linux" }));
  await waitFor(() => expect(workspace.source.getState()?.filter).toBe(build));
  expect(notice()!.textContent).toContain("Only build-linux");
  expect(owners().size).toBeLessThanOrEqual(everyone.size);
  expect(await search(user, "show sessions from")).toEqual([
    "Show sessions from all connections",
    "Show sessions from workstation",
    "Show sessions from vps-eu",
  ]);
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Show sessions from all connections" }));
  await waitFor(() => expect(notice()).toBeNull());
  expect(owners()).toEqual(everyone);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Search" }));
});

test("without several connections there is nothing to choose", async () => {
  const { user } = renderApp();
  expect(await search(user, "show sessions from")).toEqual([]);
  expect(notice()).toBeNull();
});
