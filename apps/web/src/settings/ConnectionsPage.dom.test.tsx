import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { encode } from "uqr";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readPairingQr } from "./read-pairing-qr";
import { readDesktop } from "../desktop/desktop";
import type { DesktopPairing, PairingCode, PairingReply } from "../desktop/pairing";
import { createServerSource } from "../sessions/server-source";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { connectedState } from "../test/machines";
import { fakeServer, liveSource, onLocal, result } from "../test/server";
import { PairingQr } from "./PairingQr";

vi.mock("uqr", { spy: true });

const button = "Pair Android device…";
const fingerprint = "SHA256:RXm/ruZ0eTzRXKwi1AQEDynB0VgHQ2ac9KPSFdf/YnA";
const encoded = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
const header = "whaleshark-pair 1\nname studio\nuser sam\n";
const lan = `addr 192.168.1.20 22 ssh-ed25519 ${encoded}\n`;
const example = header + `addr 100.101.102.103 22 ssh-ed25519 ${encoded}\n` + lan;
const code: PairingReply = {
  retryAfterMs: 5000,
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
  expect(page.getByText("Show a code that adds this computer to your phone.")).toBeTruthy();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  await act(async () => {
    fireEvent.click(page.getByRole("button", { name: button }));
  });
  return within(screen.getByRole("dialog", { name: "Pair Android device" }));
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("pairing an Android device", () => {
  test("without pairing the app explains how to add another machine", async () => {
    const page = await connections();
    expect(page.queryByRole("button", { name: button })).toBeNull();
    expect(
      page.getByText(
        "To add a connection to your phone, open Whaleshark on that computer, or add it by hand in the Android app.",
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
    expect(screen.queryByRole("img", { name: /^Pairing code/ })).toBeNull();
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

  test("Refresh is unavailable for five seconds, then replaces each failure with a new read", async () => {
    const read = vi
      .fn<DesktopPairing["read"]>()
      .mockResolvedValueOnce({ retryAfterMs: 5000, kind: "no-address" })
      .mockResolvedValueOnce({ retryAfterMs: 5000, kind: "missing" })
      .mockResolvedValueOnce({ retryAfterMs: 5000, kind: "invalid-user" })
      .mockResolvedValueOnce({ retryAfterMs: 5000, kind: "no-answer" })
      .mockResolvedValueOnce({ kind: "too-large", omitted: ["192.168.1.20"], retryAfterMs: 5000 })
      .mockResolvedValueOnce(code);
    const dialog = await open({ read, cancel: vi.fn() });
    const refresh = dialog.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
    for (const message of [
      "This computer has no network address a phone could reach.",
      "The ssh-keyscan program was not found. Install the OpenSSH client programs.",
      "Your user name cannot be put in a code. Add this computer by hand in the Android app.",
      "No SSH server answered on this computer at port 22. The phone connects over SSH, so turn on the SSH server, then refresh. If this computer uses only Tailscale SSH, add it by hand in the Android app.",
      "An SSH server answered on this computer, but none of its host keys fits in a pairing code. Add this computer by hand in the Android app.",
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
    expect(read).toHaveBeenCalledTimes(6);
    expect(
      dialog.getByRole("img", { name: "Pairing code for studio, with 1 addresses" }),
    ).toBeTruthy();
    expect(dialog.queryByText(/If Tailscale SSH is on/)).toBeNull();
    expect(
      dialog.getByText("10.0.0.1 was left out, so that the code stays readable."),
    ).toBeTruthy();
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
      .mockResolvedValue({ retryAfterMs: 5000, kind: "no-answer" });
    const dialog = await open({ read, cancel: vi.fn() });
    const field = dialog.getByRole<HTMLInputElement>("textbox", { name: "SSH port" });
    expect(field.value).toBe("22");
    const change = (value: string) => fireEvent.change(field, { target: { value } });
    const enter = () => fireEvent.keyDown(field, { key: "Enter" });
    for (const value of ["", "65536", "1.2"]) {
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

  test("the bridge discards malformed replies and is left out without cancellation", async () => {
    expect(readDesktop({ pairing: { read: vi.fn() } }).pairing).toBeUndefined();
    for (const bad of [
      null,
      { kind: "other" },
      { ...code, retryAfterMs: 5001 },
      { ...code, text: "x".repeat(998) },
      { ...code, addresses: [null] },
    ]) {
      const pairing = readDesktop({ pairing: { read: async () => bad, cancel: vi.fn() } }).pairing!;
      expect(await pairing.read(22)).toEqual({ retryAfterMs: 5000, kind: "failed" });
    }
  });

  test("copy the exact QR text after changing port and warn only about the included tailnet address", async () => {
    const hosts = ["100.64.2.3", "10.0.0.2", "192.168.1.20"];
    const text =
      header + hosts.map((host) => `addr ${host} 65535 ssh-ed25519 ${encoded}\n`).join("");
    const addresses = hosts.map((address, i) => ({
      address,
      tailnet: i === 0,
      type: "ssh-ed25519",
      fingerprint,
    }));
    const read = vi
      .fn<DesktopPairing["read"]>()
      .mockResolvedValueOnce({ ...code, omitted: [hosts[0]!] })
      .mockResolvedValueOnce({ ...code, text, addresses, omitted: [], retryAfterMs: 1200 })
      .mockResolvedValueOnce({
        ...code,
        text: header + text.split("\n").slice(4).join("\n"),
        addresses: addresses.slice(1),
        omitted: [hosts[0]!],
        retryAfterMs: 0,
      });
    const dialog = await open({ read, cancel: vi.fn() });
    expect(dialog.queryByText(/If Tailscale SSH is on/)).toBeNull();
    const port = dialog.getByRole("textbox", { name: "SSH port" });
    fireEvent.change(port, { target: { value: "65535" } });
    fireEvent.blur(port);
    await advance(5000);
    expect(read).toHaveBeenLastCalledWith(65535);
    const warning =
      "If Tailscale SSH is on, it may answer your phone with a host key of its own, which this app cannot see. Your phone then says the host key of 100.64.2.3 changed, and does not connect. To fix it, compare the fingerprint the phone was offered with the one another machine in your tailnet has for this computer. Only if they are the same: in the Android app, open this machine's settings, choose Forget host key for that address, connect again, and trust that fingerprint.";
    expect(dialog.getByText(warning)).toBeTruthy();
    const decoded = readPairingQr(dialog.getByRole("img"));
    expect(decoded?.data).toBe(text);
    expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Pairing text" }).value).toBe(
      text,
    );
    await act(async () => {
      fireEvent.click(dialog.getByRole("button", { name: "Copy" }));
    });
    expect(await navigator.clipboard.readText()).toBe(decoded!.data);
    const refresh = dialog.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
    await advance(1199);
    expect(refresh.disabled).toBe(true);
    await advance(1);
    expect(refresh.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(refresh);
    });
    expect(dialog.queryByText(/If Tailscale SSH is on/)).toBeNull();
    expect(
      dialog.getByText("100.64.2.3 was left out, so that the code stays readable."),
    ).toBeTruthy();
    expect(refresh.disabled).toBe(false);
  });
});

describe("the pairing QR code", () => {
  const ed = encoded;
  const qrHosts = ["100.101.102.103", "192.168.1.20", "10.0.0.1", "fd00::1"];

  function rsa(bytes: number) {
    const blob = Buffer.alloc(bytes, 1);
    blob.writeUInt32BE(7);
    blob.write("ssh-rsa", 4);
    blob.writeUInt32BE(3, 11);
    blob.writeUIntBE(65537, 15, 3);
    blob.writeUInt32BE(bytes - 22, 18);
    blob[22] = 0;
    blob[23] = 255;
    return blob.toString("base64");
  }

  function pairingCode(count: number, key = ed, name = "studio"): PairingCode {
    const type = key === ed ? "ssh-ed25519" : "ssh-rsa";
    const addresses = qrHosts
      .slice(0, count)
      .map((address, index) => ({ address, type, tailnet: index === 0, fingerprint: "" }));
    const text =
      `whaleshark-pair 1\nname ${name}\nuser sam\n` +
      addresses
        .map(
          ({ address }) =>
            `addr ${address.includes(":") ? `[${address}]` : address} 22 ${type} ${key}\n`,
        )
        .join("");
    return { kind: "code", text, name, addresses, omitted: [] };
  }

  const largeKey = rsa(690);
  const atLimit = pairingCode(
    1,
    largeKey,
    "s".repeat(997 - pairingCode(1, largeKey, "s").text.length + 1),
  );

  test.each([
    ["four Ed25519 addresses", pairingCode(4)],
    ["the version 25 limit", atLimit],
  ] as const)("%s decodes from the SVG at its displayed size", (_label, value) => {
    render(<PairingQr code={value} />);
    expect(encode).toHaveBeenLastCalledWith(
      value.text,
      expect.objectContaining({ maxVersion: 25, ecc: "M", boostEcc: true }),
    );
    const decoded = readPairingQr(
      screen.getByRole("img", {
        name: `Pairing code for ${value.name}, with ${value.addresses.length} addresses`,
      }),
    );
    expect(decoded?.data).toBe(value.text);
    expect(decoded?.version).toBeLessThanOrEqual(25);
    if (value === atLimit) {
      expect(value.text.length).toBe(997);
      expect(decoded?.version).toBe(25);
    }
  });
});

describe("port forwarding from Windows", () => {
  const setting = (allowPortForwardStreams?: boolean) =>
    ({
      kind: "settings",
      id: "machine",
      seq: 1,
      data: { defaultPermissionMode: "auto", defaultProjectTrust: "ask", allowPortForwardStreams },
    }) as const;
  const toggle = () => screen.getByRole("switch", { name: "Allow port forwarding from Windows" });

  test("the named machine accepts Space only when its directory publishes a policy, and remains authoritative", async () => {
    const { source, fake } = await liveSource({ entities: [setting()] });
    const { user } = renderApp({ source });
    act(() => openSettings("connections"));
    await screen.findByRole("dialog", { name: "Connections" });
    expect(toggle().hasAttribute("data-disabled")).toBe(true);
    await user.click(toggle());
    expect((await source.updateSettings({ allowPortForwardStreams: true })).ok).toBe(false);
    expect(fake.waiting()).not.toContain("settings.update");
    await act(async () => fake.changed(1, "e1", 1, 2, [{ ...setting(true), seq: 2 }]));
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    toggle().focus();
    await user.keyboard(" ");
    expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
      allowPortForwardStreams: false,
    });
    expect(toggle().hasAttribute("data-disabled")).toBe(true);
    await act(async () => fake.replyTo("settings.update", result({})));
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => fake.changed(1, "e1", 2, 3, [{ ...setting(false), seq: 3 }]));
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    act(() => fake.setState({ state: "connecting", ...onLocal }));
    expect(toggle().hasAttribute("data-disabled")).toBe(true);
  });
});
