import { act, waitFor } from "@testing-library/react";
import { expect, vi } from "vite-plus/test";

/** What a terminal needs to be drawn and that the test environment does not have. */
export function stubTerminalScreen() {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

/** Waits until the terminal has the focus, and returns what is typed in. */
export async function typingInTerminal() {
  await act(() => vi.dynamicImportSettled());
  await waitFor(() => expect(document.activeElement?.matches("[data-terminal-input]")).toBe(true));
  return document.activeElement;
}
