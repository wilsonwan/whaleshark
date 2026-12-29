import { act, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { DesktopQuitKey, QuitHint as Hint } from "../desktop";
import { writeSavedSetting } from "../saved-settings";
import { renderApp } from "../test/app";
import { OwnWindowBody } from "../ui/own-window-body";
import { QuitHint } from "./QuitHint";

function fakeQuitKey() {
  const listeners = new Set<(hint: Hint | null) => void>();
  const quitKey = {
    set: vi.fn<DesktopQuitKey["set"]>(),
    onHint: (listener: (hint: Hint | null) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const say = (hint: Hint | null) =>
    act(() => {
      for (const listener of listeners) listener(hint);
    });
  return { quitKey, say, listeners };
}

const bar = (body = document.body) =>
  body.querySelector<HTMLElement>('[role="status"] > .floating-layer');

test("each hint shows its words in one bar that takes no clicks, and null takes it away", () => {
  const { quitKey, say } = fakeQuitKey();
  renderApp({ desktop: { quitKey } });
  expect(bar()).toBeNull();
  say("hold");
  const shown = bar();
  expect(shown?.textContent).toBe("Hold CtrlQ to quit, or press it twice");
  expect(shown?.classList).toContain("pointer-events-none");
  say("release");
  expect(bar()).toBe(shown);
  expect(shown?.textContent).toBe("Let go to quit");
  say(null);
  expect(bar()).toBeNull();
  say("twice");
  expect(bar()?.textContent).toBe("Press CtrlQ twice to quit");
});

test("a screen reader hears the words also while a dialog is open", async () => {
  const { quitKey, say } = fakeQuitKey();
  const { user } = renderApp({ desktop: { quitKey } });
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByRole("dialog", { name: "Command palette" });
  say("release");
  expect(bar()?.parentElement?.ariaLive).toBe("polite");
  expect(bar()?.closest("[aria-hidden], [inert]")).toBeNull();
});

test("the choice is told at the start and after each change", () => {
  writeSavedSetting("window.quitKey", "twice");
  const { quitKey } = fakeQuitKey();
  renderApp({ desktop: { quitKey } });
  expect(quitKey.set.mock.calls).toEqual([["twice"]]);
  act(() => writeSavedSetting("window.quitKey", "once"));
  expect(quitKey.set.mock.calls).toEqual([["twice"], ["once"]]);
});

test("a window of its own shows the words in its own page", () => {
  const { quitKey, say, listeners } = fakeQuitKey();
  const own = document.implementation.createHTMLDocument();
  const { unmount } = render(
    <OwnWindowBody value={own.body}>
      <QuitHint quitKey={quitKey} />
    </OwnWindowBody>,
  );
  say("hold");
  expect(bar(own.body)?.textContent).toContain("to quit");
  expect(bar()).toBeNull();
  unmount();
  expect(listeners.size).toBe(0);
});

test("in a browser there is nothing", () => {
  renderApp();
  expect(screen.queryByText(/to quit/)).toBeNull();
  expect(document.querySelector('body > [role="status"]')).toBeNull();
});
