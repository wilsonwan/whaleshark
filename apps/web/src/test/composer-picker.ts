import { screen, waitFor, within } from "@testing-library/react";
import type { renderApp } from "./app";

type User = ReturnType<typeof renderApp>["user"];

const named = { name: /^Agent and model, / };
const popup = { name: "Agent and model" };

export const queryPicker = () => screen.queryByRole<HTMLButtonElement>("button", named);
export const picker = () => screen.getByRole<HTMLButtonElement>("button", named);
/** Holds the agent, the model with its provider and the level, in that order. */
export const pickerName = () => picker().getAttribute("aria-label")!.replace(/\s+/g, " ").trim();

const pickerPopup = () => within(screen.getByRole("dialog", popup));

export async function openPicker(user: User) {
  if (!screen.queryByRole("dialog", popup)) await user.click(picker());
  return within(await screen.findByRole("dialog", popup));
}

export async function closePicker(user: User) {
  const open = document.querySelector<HTMLButtonElement>('[data-picker][aria-expanded="true"]');
  const dialog = screen.getByRole("dialog", { name: /^(Agent and model|Permissions|Effort)$/ });
  open?.focus();
  await user.keyboard("{Escape}");
  await waitFor(() => {
    if (dialog.isConnected) throw new Error(`${dialog.ariaLabel} is still open`);
  });
}

function expectGone(name: string) {
  if (screen.queryByRole("dialog", { name })) throw new Error(`${name} is still open`);
}

/** The agent with this exact name, in the open picker. */
export const agentButton = (name: string) =>
  pickerPopup().getByRole<HTMLButtonElement>("button", { name });

export async function chooseAgent(user: User, name: string) {
  await openPicker(user);
  await user.click(agentButton(name));
}

/** The model rows of the open picker, as they read, without the provider headings. */
export const modelRows = () =>
  [
    ...screen
      .getByRole("dialog", popup)
      .querySelectorAll<HTMLButtonElement>("button[data-model-stop]:not([aria-expanded])"),
  ].map((row) => ({
    text: row.textContent.trim(),
    chosen: row.getAttribute("aria-pressed") === "true",
    disabled: row.disabled,
  }));

export async function chooseModel(user: User, name: string | RegExp) {
  const dialog = await openPicker(user);
  await user.click(await dialog.findByRole("button", { name }));
  await waitFor(() => expectGone(popup.name));
}

export const effortButton = () => screen.queryByRole("button", { name: /^Effort, / });
export const effort = () => effortButton()?.textContent;

/** The mode the trigger names, or null when it has no permissions. */
export const shownMode = () =>
  document.querySelector("[data-permission-mode]")?.textContent ?? null;

export async function openModes(user: User) {
  if (!screen.queryByRole("dialog", { name: "Permissions" }))
    await user.click(await screen.findByRole("button", { name: /^Permissions, / }));
  const dialog = within(await screen.findByRole("dialog", { name: "Permissions" }));
  return within(
    await dialog.findByRole("group", { name: "Permission mode" }),
  ).getAllByRole<HTMLButtonElement>("button");
}

export const isRefused = (mode: HTMLElement) => mode.getAttribute("aria-disabled") === "true";

export async function chooseMode(user: User, name: string) {
  const found = (await openModes(user)).find((mode) => mode.ariaLabel?.startsWith(name + ":"));
  if (!found) throw new Error(`No mode ${name}`);
  await user.click(found);
}
