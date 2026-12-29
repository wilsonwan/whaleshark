import { screen, within } from "@testing-library/react";
import { onTestFinished, vi } from "vite-plus/test";
import { settleTime } from "../requests";

/** What waits in the chat of a project, by the name of its card. */
export const chatCard = (name: string | RegExp) => screen.getByRole("group", { name });
export const queryChatCard = (name: string | RegExp) => screen.queryByRole("group", { name });
export const findChatCard = (name: string | RegExp) => screen.findByRole("group", { name });
export const inChatCard = (name: string | RegExp) => within(chatCard(name));

let skipped = 0;

/** Lets every card on the page stand still for long enough that a press on it counts. */
export function letCardsSettle() {
  skipped += settleTime;
  if (skipped > settleTime) return;
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + skipped);
  onTestFinished(() => {
    skipped = 0;
    clock.mockRestore();
  });
}

/** Finds a card that has stood still for long enough. */
export async function settledCard(name: string | RegExp) {
  const card = await findChatCard(name);
  letCardsSettle();
  return within(card);
}
