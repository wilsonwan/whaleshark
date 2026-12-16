import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import { getOverlays, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { readChoice } from "./choice";

class FakeAudioContext {
  static made: FakeAudioContext[] = [];
  born = performance.now();
  state = "running";
  get currentTime() {
    return (performance.now() - this.born) / 1000;
  }
  destination = {};
  started: { at: number; node: { onended: (() => void) | null } }[] = [];
  constructor() {
    FakeAudioContext.made.push(this);
  }
  createBuffer(_channels: number, length: number, rate: number) {
    return { duration: length / rate, copyToChannel: () => {} };
  }
  createBufferSource() {
    const node = {
      buffer: null,
      onended: null as (() => void) | null,
      connect: () => {},
      start: (at: number) => this.started.push({ at, node }),
    };
    return node;
  }
  suspend() {
    this.state = "suspended";
    return Promise.resolve();
  }
  resume() {
    this.state = "running";
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
}

beforeEach(() => {
  FakeAudioContext.made = [];
  vi.stubGlobal("AudioContext", FakeAudioContext);
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

const session = "000000000001/s01";

async function openReply() {
  const workspace = createWorkspace({});
  const app = renderApp({ workspace });
  await waitFor(() => expect(workspace.source.getState()?.sessions.length).toBeGreaterThan(0));
  act(() => showView({ kind: "session", id: session }));
  const buttons = await screen.findAllByRole("button", { name: "Read aloud" });
  return { ...app, workspace, button: buttons.at(-1)! };
}

test("a finished reply is read aloud with a player above the message box", async () => {
  const { user, button } = await openReply();
  await user.click(button);
  const player = await screen.findByRole("group", { name: "Reading aloud" });
  expect(button.getAttribute("aria-label")).toBe("Stop reading");
  const context = FakeAudioContext.made[0]!;
  await waitFor(() => expect(context.started.length).toBeGreaterThan(0));
  await waitFor(() => expect(within(player).getByText("Reading aloud")).toBeTruthy());
  await waitFor(() => expect(document.querySelector("[data-reading]")).not.toBeNull());
  expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();
  await user.click(within(player).getByRole("button", { name: "Pause" }));
  expect(context.state).toBe("suspended");
  expect(within(player).getByText("Paused")).toBeTruthy();
  await user.click(within(player).getByRole("button", { name: "Play" }));
  expect(context.state).toBe("running");
  await user.click(within(player).getByRole("button", { name: "Stop" }));
  expect(screen.queryByRole("group", { name: "Reading aloud" })).toBeNull();
  expect(context.state).toBe("closed");
  expect(document.querySelector("[data-reading]")).toBeNull();
  expect(button.getAttribute("aria-label")).toBe("Read aloud");
});

test("leaving the session stops the reading", async () => {
  const { user, button } = await openReply();
  await user.click(button);
  await screen.findByRole("group", { name: "Reading aloud" });
  act(() => showView({ kind: "new" }));
  await waitFor(() => expect(FakeAudioContext.made[0]!.state).toBe("closed"));
});

test("with no voice ready, the button opens the Read aloud settings", async () => {
  const { user, button, workspace } = await openReply();
  await act(() => workspace.tools.get("local")!.readAloud.deleteModel());
  await user.click(button);
  expect(getOverlays().settings).toBe("read-aloud");
});

test("the settings page chooses where the voice comes from, the voice, the speed and code blocks", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  act(() => openSettings("read-aloud"));
  const page = await screen.findByRole("dialog", { name: "Read aloud" });
  await within(page).findByText("Kokoro 82M · 103 MB · Apache-2.0");
  expect(within(page).getByRole("combobox", { name: "Voice from" }).textContent).toContain(
    "This computer's model",
  );
  expect(within(page).getByRole("combobox", { name: "Voice" }).textContent).toContain("Heart");
  await user.click(within(page).getByRole("switch", { name: "Skip code blocks" }));
  expect(readChoice().skipCode).toBe(false);
  await user.click(within(page).getByRole("combobox", { name: "Voice" }));
  await user.click(await screen.findByRole("option", { name: /Michael/ }));
  expect(readChoice().modelVoice).toBe("am_michael");
  await user.click(within(page).getByRole("button", { name: "Play a sample" }));
  expect(await within(page).findByRole("button", { name: "Stop" })).toBeTruthy();
  await user.click(within(page).getByRole("button", { name: "Remove" }));
  expect(await within(page).findByRole("button", { name: "Download" })).toBeTruthy();
});

function sized(region: HTMLElement, sizes: { scrollHeight: number; clientHeight: number }) {
  let top = 0;
  Object.defineProperties(region, {
    scrollHeight: { configurable: true, get: () => sizes.scrollHeight },
    clientHeight: { configurable: true, get: () => sizes.clientHeight },
    scrollTop: {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, sizes.scrollHeight - sizes.clientHeight));
      },
    },
  });
}

test('reading leaves the end, and "Jump to latest" shows only while the end is out of view', async () => {
  const { user, button } = await openReply();
  const region = screen.getByRole("region", { name: "Conversation" });
  const sizes = { scrollHeight: 500, clientHeight: 500 };
  sized(region, sizes);
  await user.click(button);
  await waitFor(() => expect(document.querySelector("[data-reading]")).not.toBeNull());
  fireEvent.scroll(region);
  expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();

  sizes.scrollHeight = 2000;
  region.scrollTop = 600;
  fireEvent.scroll(region);
  expect(screen.getByRole("button", { name: /Jump to latest/ })).toBeTruthy();
  region.scrollTop = 1500;
  fireEvent.scroll(region);
  expect(screen.queryByRole("button", { name: /Jump to latest/ })).toBeNull();
});
