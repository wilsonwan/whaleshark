import { act, screen, waitFor, within } from "@testing-library/react";
import { unfoldComputer } from "../test/machines";
import type { PairedPhone, PairingChange } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  readDesktop,
  type BackgroundState,
  type DesktopBackground,
  type DesktopLinux,
  type DesktopPhones,
  type PhonesDoor,
} from "../desktop";
import { openSettings } from "../shell";
import { renderApp } from "../test/app";
import { connectedState, fakeServer, result, sourceOf } from "../test/server";
import { restoreRealTimers } from "../test/timers";
import { sampleCode, samplePhones } from "./mock-source";

afterEach(() => restoreRealTimers());

const showWindows = async () => {
  act(() => openSettings("windows"));
  await screen.findByRole("dialog", { name: "Windows" });
  await flush();
};

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const door = { port: 28222, addresses: [{ address: "192.168.1.20", tailnet: false }] };

/** The app stays open in the background, as the desktop app says. */
function keepRunning() {
  const told = new Set<(state: BackgroundState) => void>();
  const tell = (state: BackgroundState) =>
    act(() => {
      for (const listener of told) listener(state);
    });
  const part = {
    state: async () => ({ on: false }),
    onChange: (listener: (state: BackgroundState) => void) => {
      told.add(listener);
      return () => told.delete(listener);
    },
    set: vi.fn<DesktopBackground["set"]>(async (on) => {
      tell({ on });
      return { ok: true };
    }),
    onClosed: () => () => {},
  } satisfies DesktopBackground;
  return { part, tell };
}

async function connections(first: PhonesDoor = { open: false }) {
  const background = keepRunning();
  const told = new Set<(state: PhonesDoor) => void>();
  const windows = {
    state: vi.fn(async () => first),
    onChange: (listener: (state: PhonesDoor) => void) => {
      told.add(listener);
      return () => told.delete(listener);
    },
    needs: vi.fn<DesktopPhones["needs"]>(async () => ({ permission: true })),
    prepare: vi.fn<DesktopPhones["prepare"]>(async () => ({ door })),
    done: vi.fn(),
    renew: vi.fn<DesktopPhones["renew"]>(async () => ({ ok: true })),
    later: vi.fn(),
    stopAllowing: vi.fn<DesktopPhones["stopAllowing"]>(async () => ({ ok: true })),
  } satisfies DesktopPhones;
  const linux: DesktopLinux = {
    state: async () => ({ systems: [{ id: "{1}", name: "Ubuntu" }], chosen: "{1}" }),
    onChange: () => () => {},
    choose: () => {},
    folder: async () => undefined,
    enableSystemd: async () => ({ ok: true }),
    setUp: () => {},
    restartWindows: async () => false,
    phones: windows,
    background: background.part,
  };
  const state = connectedState(1, "0.7.0", ["phones", "phoneDoor"]);
  const fake = fakeServer(state);
  const { user } = renderApp({
    source: sourceOf(fake),
    desktop: {
      platform: "windows",
      localServer: true,
      linux,
      server: fake.server,
    },
  });
  act(() => openSettings("connections"));
  await screen.findByRole("dialog", { name: "Connections" });
  await flush();
  const asked = (method: string) => fake.requests.filter((one) => one.method === method);
  return {
    user,
    fake,
    windows,
    background,
    asked,
    tell: (next: PhonesDoor) =>
      act(() => {
        for (const listener of told) listener(next);
      }),
    list: (phones: PairedPhone[]) =>
      act(async () => fake.replyTo("phones.subscribe", result({ phones }))),
    change: (change: PairingChange) =>
      act(async () =>
        fake.emit({
          kind: "event",
          connection: 1,
          name: "phones.pairing",
          data: { pairing: 1, change },
        }),
      ),
    begin: async () => {
      await user.click(screen.getByRole("button", { name: "Add a phone" }));
      await flush();
    },
  };
}

const dialog = () => within(screen.getByRole("dialog", { name: "Add a phone" }));
const press = (name: string) => dialog().getByRole("button", { name });

test("says what a phone can do before Windows asks, and then shows a code for this computer", async () => {
  const { user, fake, windows, asked, tell, list, begin, change, background } = await connections();
  await list([]);
  await begin();
  expect(dialog().getByText(/start Windows programs. Add only your own phone/)).toBeTruthy();
  expect(dialog().getByText(/only while Whaleshark runs/)).toBeTruthy();
  expect(dialog().getByText(/Windows asks for permission next.*Windows PowerShell/)).toBeTruthy();
  expect(dialog().queryByRole("checkbox")).toBeNull();
  expect(dialog().queryByText(/blocks Whaleshark/)).toBeNull();
  expect(windows.prepare).not.toHaveBeenCalled();
  expect(asked("phones.pair")).toEqual([]);

  let ready!: (reply: Awaited<ReturnType<DesktopPhones["prepare"]>>) => void;
  windows.prepare.mockReturnValueOnce(new Promise((resolve) => (ready = resolve)));
  await user.click(press("Continue"));
  expect(windows.prepare).toHaveBeenCalledWith({ unblock: false });
  for (const [step, text] of [
    ["permission", /Press Yes there/],
    ["linux", /Getting Linux ready/],
    ["check", /Checking the way/],
  ] as const) {
    tell({ open: false, step });
    expect(dialog().getByRole("status").textContent).toMatch(text);
  }
  await act(async () => ready({ door, note: "Strong Wall may be in the way." }));
  tell({ open: true });
  expect(asked("phones.pair")[0]?.params).toEqual({ door });
  await act(async () => fake.replyTo("phones.pair", result(sampleCode())));
  expect(dialog().getByRole("img")).toBeTruthy();
  expect(dialog().getByText("Strong Wall may be in the way.")).toBeTruthy();
  expect(dialog().queryByRole("button", { name: "Add by hand" })).toBeNull();
  await change({ state: "asked", name: "Pixel 11", number: "042917" });
  expect(screen.getByText("042 917")).toBeTruthy();
  await change({ state: "connected", name: "Pixel 11" });
  expect(dialog().queryByRole("status")).toBeNull();
  expect(windows.done).not.toHaveBeenCalled();
  expect(dialog().getByText(/change this in Settings, under Windows/)).toBeTruthy();
  const offer = dialog().getByRole("checkbox", { name: /Keep running in the background/ });
  expect(offer.getAttribute("aria-checked")).toBe("false");
  await user.click(offer);
  expect(background.part.set).toHaveBeenCalledExactlyOnceWith(true);
  expect(offer.getAttribute("aria-checked")).toBe("true");
  await user.click(press("Done"));
  expect(windows.done).toHaveBeenCalledTimes(1);
});

test("a network that is not private is let in only when the person chooses it", async () => {
  const { user, windows, begin, list } = await connections();
  await list([]);
  windows.needs.mockResolvedValue({ permission: false, network: "public" });
  await begin();
  expect(dialog().getByText(/Windows counts the network you are on as public/)).toBeTruthy();
  expect(dialog().queryByText(/asks for permission/)).toBeNull();
  const choice = dialog().getByRole("checkbox", { name: /Phones on this network may connect too/ });
  expect(choice.getAttribute("aria-checked")).toBe("false");
  expect(dialog().getByText(/Choose this at home, not in a café/)).toBeTruthy();
  await user.click(choice);
  expect(dialog().getByText(/asks for permission/)).toBeTruthy();
  windows.prepare.mockResolvedValueOnce({ message: "Windows did not get permission." });
  await user.click(press("Continue"));
  expect(windows.prepare).toHaveBeenCalledWith({ network: "public", unblock: false });
  expect(dialog().getByRole("alert").textContent).toBe("Windows did not get permission.");
  await user.click(press("Try again"));
  await flush();
  expect(windows.done).toHaveBeenCalledTimes(1);
  expect(windows.needs).toHaveBeenCalledTimes(2);
  await user.click(press("Continue"));
  expect(windows.prepare).toHaveBeenLastCalledWith({ unblock: false });
});

test("says that a rule is turned off, and names the other kind of network", async () => {
  const { user, windows, begin, list } = await connections();
  await list([]);
  windows.needs.mockResolvedValue({ permission: true, blocked: true, network: "organisation" });
  await begin();
  expect(
    dialog().getByText(/has a rule that blocks Whaleshark, and continuing turns it off/),
  ).toBeTruthy();
  expect(dialog().getByText(/holds for every network of an organisation/)).toBeTruthy();
  await user.click(dialog().getByRole("checkbox"));
  await user.click(press("Continue"));
  expect(windows.prepare).toHaveBeenCalledWith({ network: "organisation", unblock: true });
});

test("says why nothing can come in, and looks again", async () => {
  const { user, windows, begin, list } = await connections();
  await list([]);
  windows.needs.mockResolvedValueOnce({ message: "Ask the people who manage it." });
  await begin();
  expect(dialog().getByRole("alert").textContent).toBe("Ask the people who manage it.");
  await user.click(press("Try again"));
  expect(await dialog().findByRole("button", { name: "Continue" })).toBeTruthy();
});

test("closing the dialog while Windows asks closes the way again", async () => {
  const { user, windows, begin, list, asked } = await connections();
  await list([]);
  await begin();
  let ready!: (reply: Awaited<ReturnType<DesktopPhones["prepare"]>>) => void;
  windows.prepare.mockReturnValueOnce(new Promise((resolve) => (ready = resolve)));
  await user.click(press("Continue"));
  await user.click(press("Close"));
  expect(windows.done).toHaveBeenCalledTimes(1);
  await act(async () => ready({ door }));
  expect(asked("phones.pair")).toEqual([]);
});

test("the list says when its phones can connect, and why they cannot", async () => {
  const { list, tell } = await connections({ open: true });
  await list(samplePhones());
  expect(screen.getByText(/They can connect only while Whaleshark is open/)).toBeTruthy();
  tell({ open: false, problem: "The firewall no longer lets phones in." });
  expect(screen.getByRole("alert").textContent).toBe("The firewall no longer lets phones in.");
  expect(screen.queryByText(/They can connect only/)).toBeNull();
});

test("the app goes on in the background only when the person turns that on", async () => {
  const { user, background, list } = await connections();
  await list(samplePhones());
  expect(screen.queryByRole("switch", { name: "Keep running in the background" })).toBeNull();
  unfoldComputer("This computer");
  expect(screen.getByText(/When you close Whaleshark, agents/)).toBeTruthy();
  background.tell({ on: true });
  expect(screen.getByText(/also when its window is closed. When you quit/)).toBeTruthy();
  expect(screen.getByText(/They can connect while Whaleshark runs/)).toBeTruthy();
  await showWindows();
  const setting = screen.getByRole("switch", { name: "Keep running in the background" });
  expect(setting.getAttribute("aria-checked")).toBe("false");
  await user.click(setting);
  expect(background.part.set).toHaveBeenCalledExactlyOnceWith(true);
  background.tell({ on: true, notAtSignIn: true });
  expect(screen.getByText(/does not start Whaleshark when you sign in/)).toBeTruthy();
  background.part.set.mockResolvedValueOnce({ ok: false, message: "The disk is full." });
  await user.click(setting);
  expect(screen.getByText("The disk is full.")).toBeTruthy();
});

test("says what stays when Whaleshark is removed, and where to read more", async () => {
  await connections();
  expect(screen.queryByText("Removing Whaleshark")).toBeNull();
  await showWindows();
  const removing = within(screen.getByRole("region", { name: "Removing Whaleshark" }));
  expect(removing.getByRole("heading", { name: "Removing Whaleshark" })).toBeTruthy();
  expect(screen.getByText(/Linux stays, with your projects/)).toBeTruthy();
  const guide = screen.getByRole("link", { name: "How to delete that too" });
  expect(guide.getAttribute("href")).toMatch(/docs\/remove-from-windows\.md$/);
});

test.each([
  ["a second phone", samplePhones(), false],
  ["a first phone, when the app keeps running already", [], true],
])("the window closes by itself for %s", async (_name, phones, on) => {
  const { fake, list, begin, change, user, background } = await connections();
  await list(phones);
  await begin();
  await user.click(press("Continue"));
  await act(async () => fake.replyTo("phones.pair", result(sampleCode())));
  background.tell({ on });
  await change({ state: "connected", name: "Pixel 11" });
  expect(screen.queryByRole("dialog", { name: "Add a phone" })).toBeNull();
});

test("an agreement for a kind of network can be taken back while it holds", async () => {
  const { user, windows, tell } = await connections();
  await showWindows();
  const line = "Phones may connect on public networks";
  expect(screen.queryByText(line)).toBeNull();
  tell({ open: true, agreed: ["public"] });
  expect(screen.getByText(line)).toBeTruthy();
  windows.stopAllowing.mockResolvedValueOnce({ ok: false, message: "Press Yes." });
  await user.click(screen.getByRole("button", { name: "Stop allowing" }));
  expect(windows.stopAllowing).toHaveBeenCalledExactlyOnceWith("public");
  expect(screen.getByText("Press Yes.")).toBeTruthy();
  tell({ open: true });
  expect(screen.queryByText(line)).toBeNull();
});

const updated = "Phones cannot connect until Windows allows the new version of Whaleshark.";
const notice = () => screen.queryByRole("dialog", { name: "Allow the new version" });

test("asks once after an update, and lets phones in as before", async () => {
  const { user, windows, tell } = await connections();
  expect(notice()).toBeNull();
  const renew = { networks: ["public" as const], later: false };
  tell({ open: false, problem: updated, renew });
  const shown = within(notice()!);
  expect(shown.getByText(/allows the new version.*public networks, as you chose/)).toBeTruthy();
  windows.renew.mockResolvedValueOnce({ ok: false, message: "Windows did not get permission." });
  await user.click(shown.getByRole("button", { name: "Allow" }));
  expect(shown.getByRole("alert").textContent).toBe("Windows did not get permission.");
  await user.click(shown.getByRole("button", { name: "Allow" }));
  expect(windows.renew).toHaveBeenCalledTimes(2);
  tell({ open: true });
  expect(notice()).toBeNull();
});

test("closing the question only puts it away, and Connections keeps the reason and the button", async () => {
  const { user, windows, tell } = await connections();
  tell({ open: false, problem: updated, renew: { networks: [], later: false } });
  expect(notice()).toBeTruthy();
  await user.click(within(notice()!).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(notice()).toBeNull());
  expect(windows.later).not.toHaveBeenCalled();
  expect(screen.getByText(updated)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Allow" }));
  expect(windows.renew).toHaveBeenCalledOnce();
});

test("after Later, Connections keeps the reason and the button", async () => {
  const { user, windows, tell, list } = await connections();
  await list(samplePhones());
  tell({ open: false, problem: updated, renew: { networks: [], later: false } });
  expect(within(notice()!).queryByText(/as you chose/)).toBeNull();
  await user.click(within(notice()!).getByRole("button", { name: "Later" }));
  expect(windows.later).toHaveBeenCalledOnce();
  tell({ open: false, problem: updated, renew: { networks: [], later: true } });
  expect(notice()).toBeNull();
  expect(screen.getByText(updated)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Allow" }));
  expect(windows.renew).toHaveBeenCalledOnce();
});

test("the reader takes only well formed answers", async () => {
  const raw = {
    state: async (): Promise<unknown> => ({ open: "yes", step: "dance", problem: 3 }),
    onChange: () => () => {},
    needs: vi.fn(async (): Promise<unknown> => ({ permission: true, network: "moon" })),
    prepare: vi.fn(async (): Promise<unknown> => undefined),
    done: () => {},
    renew: vi.fn(async (): Promise<unknown> => ({ ok: "yes" })),
    later: () => {},
    stopAllowing: async () => undefined,
  };
  const rest = Object.fromEntries(
    ["state", "onChange", "choose", "folder", "enableSystemd", "setUp", "restartWindows"].map(
      (name) => [name, () => {}],
    ),
  );
  const phones = readDesktop({ linux: { ...rest, phones: raw } }).linux!.phones!;
  expect(await phones.state()).toEqual({ open: false });
  expect(await phones.needs()).toEqual({ permission: true });
  expect(await phones.renew()).toEqual({ ok: false, message: expect.any(String) });
  raw.needs.mockRejectedValueOnce(new Error("gone"));
  expect(await phones.needs()).toHaveProperty("message");
  expect(await phones.prepare({ unblock: false })).toHaveProperty("message");
  raw.prepare.mockResolvedValueOnce({ door: { port: 1, addresses: [{ address: "a" }, null] } });
  expect(await phones.prepare({ unblock: false })).toEqual({
    door: { port: 1, addresses: [{ address: "a", tailnet: false }] },
  });
  const without = { ...rest, phones: { ...raw, done: undefined } };
  expect(readDesktop({ linux: without }).linux!.phones).toBeUndefined();
});
