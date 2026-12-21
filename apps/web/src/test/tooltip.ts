import { act, fireEvent } from "@testing-library/react";
import { vi } from "vite-plus/test";
import { restoreRealTimers } from "./timers";

/** Points the mouse at `element` and lets the tooltip's open delay pass without waiting for it. */
export async function hoverForTooltip(element: Element) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    fireEvent.mouseEnter(element);
    fireEvent.mouseMove(element);
    await act(async () => vi.advanceTimersByTime(1000));
  } finally {
    restoreRealTimers();
  }
}
