import { act, fireEvent, screen, within } from "@testing-library/react";
import { rememberShow } from "../forge/show";

export function showEverythingInForge() {
  rememberShow("pullRequests", "everything");
  rememberShow("issues", "everything");
}

/** The item the Forge shows, or its list when nothing is chosen. */
export function forgeColumn(name?: "list" | "detail") {
  const page = screen.getByRole("region", { name: "Forge" });
  const column = (which: string) => page.querySelector<HTMLElement>(`[data-column="${which}"]`);
  return (name ? column(name) : (column("detail") ?? column("list"))) ?? page;
}

/** Opens Work on this in the Forge item and picks the entry, or the first entry. */
export async function workOnThis(entry?: string | RegExp) {
  const region = screen.getByRole("region", { name: "Forge" });
  await act(async () => {
    fireEvent.click(within(region).getByRole("button", { name: /Work on this/ }));
  });
  const item = entry
    ? screen.getByRole("menuitem", { name: entry })
    : screen.getAllByRole("menuitem")[0]!;
  await act(async () => {
    fireEvent.click(item);
  });
}

/** Finds a button in the Forge item, including one inside the closed More actions panel. */
export function actionButton(root: HTMLElement, name: string | RegExp) {
  const shown = within(root).queryAllByRole("button", { name });
  if (shown.length === 1) return shown[0]!;
  return within(root).getByRole("button", { name, hidden: true });
}
