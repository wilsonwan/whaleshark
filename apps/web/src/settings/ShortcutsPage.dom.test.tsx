import { act, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";

test("the shortcuts search keeps the commands whose title or keys match", async () => {
  const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
  act(() => openSettings("shortcuts"));
  const dialog = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  const rows = () =>
    dialog
      .queryAllByText(/./, { selector: "[data-setting-name] > div > div > span:first-child" })
      .map((row) => row.textContent);
  const all = rows().length;
  expect(all).toBeGreaterThan(3);
  const search = dialog.getByRole("searchbox", { name: "Search shortcuts" });
  await user.type(search, "palette");
  expect(rows()).toEqual(["Command palette"]);
  await user.clear(search);
  await user.type(search, "ctrl+,");
  expect(rows().length).toBeGreaterThan(0);
  expect(rows().length).toBeLessThan(all);
  await user.clear(search);
  await user.type(search, "no such shortcut");
  expect(rows()).toEqual([]);
  expect(dialog.getByRole("status").textContent).toBe("No shortcut matches.");
});
