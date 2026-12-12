import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import type { DesktopPairing, PairingCode, PairingReply } from "../desktop/pairing";
import { createServerSource } from "../sessions/server-source";
import { renderApp } from "../test/app";
import { connectedState } from "../test/machines";
import { fakeServer } from "../test/server";

const button = "Pair Android device…";
const fingerprint = "SHA256:RXm/ruZ0eTzRXKwi1AQEDynB0VgHQ2ac9KPSFdf/YnA";
const encoded = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
const header = "whaleshark-pair 1\nname studio\nuser sam\n";
const lan = `addr 192.168.1.20 22 ssh-ed25519 ${encoded}\n`;
const example = header + `addr 100.101.102.103 22 ssh-ed25519 ${encoded}\n` + lan;
const code: PairingCode = {
  kind: "code",
  name: "studio",
  addresses: [{ address: "192.168.1.20", type: "ssh-ed25519", fingerprint, tailnet: false }],
  text: header + lan,
  omitted: ["10.0.0.1"],
};

async function connections(pairing?: DesktopPairing) {
  const { server } = fakeServer(connectedState(1));
  const { user } = renderApp({
    source: createServerSource(server),
    desktop: { server, ...readDesktop({ pairing }) },
  });
  await user.click(screen.getByRole("button", { name: /^Connections: / }));
  return within(await screen.findByRole("dialog", { name: "Connections" }));
}

async function open(pairing: DesktopPairing) {
  const page = await connections(pairing);
  expect(
    page.getByText("Android: show a code that adds this computer to your phone."),
  ).toBeTruthy();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  await act(async () => {
    fireEvent.click(page.getByRole("button", { name: button }));
  });
  return within(screen.getByRole("dialog", { name: "Pair Android device" }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("without pairing the app explains how to add another machine", async () => {
  const page = await connections();
  expect(page.queryByRole("button", { name: button })).toBeNull();
  expect(
    page.getByText(
      "To add a machine to your phone, open Whaleshark on that machine, or add it by hand in the Android app.",
    ),
  ).toBeTruthy();
});

test("the browser sample shows and copies the example with instructions and both fingerprints", async () => {
  const { user } = renderApp();
  await user.keyboard("{Control>},{/Control}");
  await user.click(
    within(screen.getByRole("navigation", { name: "Settings pages" })).getByRole("button", {
      name: "Connections",
    }),
  );
  expect(screen.queryByRole("img", { name: /Pairing code/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: button }));
  const dialog = within(await screen.findByRole("dialog", { name: "Pair Android device" }));
  expect(dialog.getByText("Sample data")).toBeTruthy();
  expect(
    dialog.getByRole("img", { name: "Pairing code for studio, with 2 addresses" }),
  ).toBeTruthy();
  const field = dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Pairing text" });
  expect(field.value).toBe(example);
  expect(field.readOnly).toBe(true);
  expect(dialog.getAllByText(fingerprint)).toHaveLength(2);
  expect(
    dialog.getByText(/Your phone then says the host key of 100\.101\.102\.103 changed/),
  ).toBeTruthy();
  expect(
    dialog.getByText(/In the Android app, choose Add a machine, then Scan a QR code/),
  ).toBeTruthy();
  expect(dialog.getByText(/This code holds no password/)).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Copy" }));
  expect(await navigator.clipboard.readText()).toBe(example);
  expect(dialog.getByText("Copied")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(document.body.contains(field)).toBe(false);
  expect(document.querySelector('svg[aria-label^="Pairing code"]')).toBeNull();
});

test("no scan until open, and closing cancels a pending read and discards its result", async () => {
  const read = vi.fn<DesktopPairing["read"]>();
  const cancel = vi.fn();
  const page = await connections({ read, cancel });
  expect(read).not.toHaveBeenCalled();
  let finish!: (value: PairingReply) => void;
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(page.getByRole("button", { name: button }));
  const dialog = within(screen.getByRole("dialog", { name: "Pair Android device" }));
  expect(dialog.getByText("Looking for this computer's addresses…")).toBeTruthy();
  expect(read).toHaveBeenCalledExactlyOnceWith(22);
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(cancel).toHaveBeenCalledOnce();
  await act(async () => finish(code));
  expect(screen.queryByRole("img", { name: /Pairing code/ })).toBeNull();
});

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

test("Refresh is unavailable for five seconds, then replaces each failure with a new read", async () => {
  const read = vi
    .fn<DesktopPairing["read"]>()
    .mockResolvedValueOnce({ kind: "no-address" })
    .mockResolvedValueOnce({ kind: "missing" })
    .mockResolvedValueOnce({ kind: "invalid-user" })
    .mockResolvedValueOnce({ kind: "no-answer", omitted: [] })
    .mockResolvedValueOnce(code);
  const dialog = await open({ read, cancel: vi.fn() });
  const refresh = dialog.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
  for (const message of [
    "This computer has no network address a phone could reach.",
    "The ssh-keyscan program was not found. Install the OpenSSH client programs.",
    "Your user name cannot be put in a code. Add this computer by hand in the Android app.",
    "No SSH server answered on this computer at port 22. The phone connects over SSH, so turn on the SSH server, then refresh. If this computer uses only Tailscale SSH, add it by hand in the Android app.",
  ]) {
    expect(dialog.getByText(message)).toBeTruthy();
    expect(dialog.queryByRole("img")).toBeNull();
    await advance(4999);
    expect(refresh.disabled).toBe(true);
    fireEvent.click(refresh);
    await advance(1);
    expect(refresh.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(refresh);
    });
  }
  expect(read).toHaveBeenCalledTimes(5);
  expect(
    dialog.getByRole("img", { name: "Pairing code for studio, with 1 addresses" }),
  ).toBeTruthy();
  expect(dialog.queryByText(/If Tailscale SSH is on/)).toBeNull();
  expect(dialog.getByText("10.0.0.1 was left out, so that the code stays readable.")).toBeTruthy();
  expect(dialog.getByRole("list", { name: "Addresses" }).textContent).toContain(
    "192.168.1.20 ssh-ed25519",
  );
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error());
  await act(async () => {
    fireEvent.click(dialog.getByRole("button", { name: "Copy" }));
  });
  expect(dialog.getByText(/Could not copy/)).toBeTruthy();
});

test("Enter and blur commit a valid port once and collapse changes until five seconds pass", async () => {
  const read = vi
    .fn<DesktopPairing["read"]>()
    .mockResolvedValue({ kind: "no-answer", omitted: [] });
  const dialog = await open({ read, cancel: vi.fn() });
  const field = dialog.getByRole<HTMLInputElement>("textbox", { name: "SSH port" });
  expect(field.value).toBe("22");
  const change = (value: string) => fireEvent.change(field, { target: { value } });
  const enter = () => fireEvent.keyDown(field, { key: "Enter" });
  for (const value of ["", "0", "65536", "1.2", "abc", "1e2"]) {
    change(value);
    enter();
    expect(dialog.getByRole("alert").textContent).toBe("Use a port from 1 to 65535.");
  }
  change("2222");
  enter();
  change("65535");
  fireEvent.blur(field);
  await advance(4999);
  expect(read).toHaveBeenCalledExactlyOnceWith(22);
  await advance(1);
  expect(read).toHaveBeenLastCalledWith(65535);
  expect(dialog.getByText(/at port 65535\./)).toBeTruthy();
  await advance(5000);
  change("1");
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => {
    enter();
  });
  fireEvent.blur(field);
  await advance(5000);
  expect(read.mock.calls).toEqual([[22], [65535], [1]]);
});

test("discard malformed replies and a bridge without cancellation", async () => {
  expect(readDesktop({ pairing: { read: vi.fn() } }).pairing).toBeUndefined();
  for (const bad of [
    null,
    { kind: "other" },
    { ...code, text: "x".repeat(998) },
    { ...code, addresses: [null] },
    { ...code, omitted: ["\n"] },
  ]) {
    const pairing = readDesktop({ pairing: { read: async () => bad, cancel: vi.fn() } }).pairing!;
    expect(await pairing.read(22)).toEqual({ kind: "failed" });
  }
});
