import { inSize, type DeviceSetup, type MethodName } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { resetToolTabs } from "../test/app";
import { openDeviceTab, startApp } from "../test/devices";
import { flush, result } from "../test/server";
import { timeLeft } from "./words";

const offer = {
  offer: "offer-1",
  download: 2_869_048_886,
  disk: 10_607_000_000,
  terms: "Terms and Conditions\n\n1. Introduction",
};
const missing = { tools: "missing" as const, devices: [] };
const emulators: DeviceSetup = { for: "emulators" };

beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
});

async function start(features = ["devices", "device-phones", "device-tools"]) {
  const at = await startApp(features);
  await openDeviceTab(at.user);
  return {
    ...at,
    async reply(method: MethodName, answer: ReturnType<typeof result>) {
      await waitFor(() => expect(at.fake.waiting()).toContain(method));
      await act(async () => {
        at.fake.replyTo(method, answer);
        await flush();
      });
    },
  };
}
const refusal = (message: string) =>
  ({ outcome: "error", connection: 1, code: "failed", message }) as never;

test("the tools are offered with their size, and installed after one yes", async () => {
  const at = await start();
  await at.list({ ...missing, setup: emulators });
  screen.getByText("There are no Android tools on this computer yet");
  const accept = screen.getByRole("button", { name: "Accept and install" });
  expect(accept.hasAttribute("data-disabled")).toBe(true);
  await at.reply("devices.toolsOffer", result(offer));
  screen.getByText(/2\.9 GB to download, about 11 GB on the disk/);
  await at.user.click(accept);
  expect(at.requests("devices.installTools").map(({ params }) => params)).toEqual([
    { offer: "offer-1" },
  ]);
  await at.reply("devices.installTools", result({}));

  const progress = { received: 900_000_000, total: offer.download, secondsLeft: 240 };
  await at.changed({ ...missing, setup: { ...emulators, progress } });
  screen.getByText("0.9 of 2.9 GB, 4 min left");
  expect(Number(screen.getByRole("progressbar").getAttribute("aria-valuenow"))).toBeCloseTo(
    31.37,
    1,
  );
  await at.changed({
    ...missing,
    setup: {
      ...emulators,
      progress: { received: offer.download, total: offer.download, isUnpacking: true },
    },
  });
  screen.getByText("Unpacking");
  await at.user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(at.requests("devices.cancelTools")).toHaveLength(1);
});

test("the terms are shown word for word, and can be accepted there", async () => {
  const at = await start();
  await at.list({ ...missing, setup: emulators });
  await at.reply("devices.toolsOffer", result(offer));
  await at.user.click(screen.getByRole("button", { name: "Read Google’s terms" }));
  const dialog = await screen.findByRole("dialog", { name: /Google’s terms/ });
  expect(dialog.textContent).toContain(offer.terms);
  await at.user.click(screen.getAllByRole("button", { name: "Accept and install" }).at(-1)!);
  expect(at.requests("devices.installTools")).toHaveLength(1);
});

test("an offer that cannot be had can be asked for again", async () => {
  const at = await start();
  await at.list({ ...missing, setup: { for: "phones" } });
  await at.reply("devices.toolsOffer", refusal("Google’s list cannot be read now."));
  expect(screen.getByRole("alert").textContent).toBe("Google’s list cannot be read now.");
  await at.user.click(screen.getByRole("button", { name: "Try again" }));
  await at.reply("devices.toolsOffer", result({ ...offer, download: 9_571_024, disk: 21_000_000 }));
  screen.getByText(/10 MB to download, about 21 MB on the disk/);
});

test("a refused or failed installation says why, and the offer is asked for again", async () => {
  const at = await start();
  await at.list({ ...missing, setup: { ...emulators, problem: "The disk is full." } });
  await at.reply("devices.toolsOffer", result(offer));
  expect(screen.getByRole("alert").textContent).toBe("The disk is full.");
  await at.user.click(screen.getByRole("button", { name: "Accept and install" }));
  await at.reply("devices.installTools", refusal("Google offers something else now."));
  expect(screen.getByRole("alert").textContent).toBe("Google offers something else now.");
  await at.reply("devices.toolsOffer", result({ ...offer, offer: "offer-2" }));
  await at.user.click(screen.getByRole("button", { name: "Accept and install" }));
  expect(at.requests("devices.installTools").at(-1)!.params).toEqual({ offer: "offer-2" });
});

test("where only emulators lack something, the row for a new one leads there", async () => {
  const at = await start();
  await at.list({ tools: "ready", devices: [], setup: emulators });
  screen.getByRole("button", { name: "Connect a phone" });
  expect(at.requests("devices.toolsOffer")).toHaveLength(0);
  await at.user.click(screen.getByRole("button", { name: /New emulator/ }));
  await at.reply("devices.toolsOffer", result(offer));
  await at.user.click(screen.getByRole("button", { name: "Accept and install" }));
  expect(at.requests("devices.installTools")).toHaveLength(1);
});

test("a computer that cannot run emulators says so, and still reaches phones", async () => {
  const at = await start();
  const problem = { atOnce: 1, memory: 8 * 1024 ** 3, problem: "kvm-closed" as const };
  await at.list({ ...missing, emulators: problem, setup: { for: "phones" } });
  screen.getByText("This computer cannot run emulators yet");
  screen.getByText(/To reach a phone, this computer needs/);
  await at.changed(missing);
  screen.getByText("Google has none for this kind of computer.");
});

test("sizes and times are short", () => {
  expect(inSize(9_571_024)).toBe("10 MB");
  expect(inSize(40_000_000, 2_869_048_886)).toBe("0.0 of 2.9 GB");
  expect(inSize(3_000_000, 9_571_024)).toBe("3 of 10 MB");
  expect(inSize(10_041_671_101)).toBe("10 GB");
  expect([20, 240, 7_300].map(timeLeft)).toEqual(["1 min left", "4 min left", "2 h left"]);
});

const memory = 32 * 1024 ** 3;
const ready = {
  tools: "ready" as const,
  devices: [],
  emulators: { atOnce: 1, memory, versions: ["17"], hasMoreVersions: true as const },
};

test("a new emulator can have an Android that is installed first", async () => {
  const at = await start(["devices", "device-make", "device-tools"]);
  await at.list(ready);
  await at.user.click(screen.getByRole("button", { name: "New emulator" }));
  await screen.findByRole("dialog", { name: "New emulator" });
  await at.user.click(screen.getByRole("button", { name: "Tablet" }));
  expect(at.requests("devices.moreVersions")).toHaveLength(0);
  await at.user.click(screen.getByRole("combobox", { name: "Android" }));
  await screen.findByText("Looking for others");
  await at.reply(
    "devices.moreVersions",
    result({ versions: [{ version: "15", download: 1_600_000_000 }] }),
  );
  await at.user.click(await screen.findByRole("option", { name: /15.*1\.6 GB to download/ }));

  await waitFor(() => expect(at.requests("devices.toolsOffer")).toHaveLength(1));
  expect(at.requests("devices.toolsOffer")[0]!.params).toEqual({ version: "15" });
  await at.reply("devices.toolsOffer", result({ ...offer, download: 1_600_000_000 }));
  screen.getByText(/Android 15 is not on this computer yet\. This happens once: 1\.6 GB/);
  expect(screen.queryByRole("button", { name: "Create and start" })).toBeNull();
  await at.user.click(screen.getByRole("button", { name: "Accept and install" }));
  expect(at.requests("devices.installTools")[0]!.params).toEqual({
    offer: "offer-1",
    emulator: { size: "tablet", version: "15" },
  });
  await at.reply("devices.installTools", result({}));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  const setup: DeviceSetup = { for: "emulators", version: "15" };
  const progress = { received: 800_000_000, total: 1_600_000_000 };
  await at.changed({ ...ready, setup: { ...setup, progress } });
  screen.getByText("Installing Android 15");
  screen.getByText("0.8 of 1.6 GB");
  await at.changed({ ...ready, setup: { ...setup, problem: "The disk is full." } });
  screen.getByText("Android 15: The disk is full.");
});

test("versions that cannot be asked for leave those that are there", async () => {
  const at = await start(["devices", "device-make", "device-tools"]);
  await at.list(ready);
  await at.user.click(screen.getByRole("button", { name: "New emulator" }));
  await at.user.click(await screen.findByRole("combobox", { name: "Android" }));
  await at.reply("devices.moreVersions", refusal("Google’s list cannot be read now."));
  screen.getByText("Google’s list cannot be read now.");
  await at.user.click(screen.getByRole("option", { name: "17" }));
  expect(screen.getByRole("button", { name: "Create and start" })).toBeTruthy();
});

test("a server that installs no other Android offers only those it has", async () => {
  const at = await start(["devices", "device-make", "device-tools"]);
  const { hasMoreVersions: _, ...emulators } = ready.emulators;
  await at.list({ ...ready, emulators });
  await at.user.click(screen.getByRole("button", { name: "New emulator" }));
  await screen.findByRole("dialog", { name: "New emulator" });
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("the progress stands in the conversation while the agent waits for the tools", async () => {
  const at = await start();
  await at.list({ ...missing, setup: emulators });
  const call = {
    id: "t1",
    seq: 1,
    rev: 1,
    time: 1,
    kind: "tool",
    status: "running",
    duration: null,
    tool: {
      kind: "other",
      name: "mcp__whaleshark__device_install_tools",
      input: "{}",
      summary: null,
      output: null,
      outputCut: false,
    },
  };
  await at.timeline(call);
  const conversation = screen.getByRole("region", { name: "Conversation" });
  const progress = { received: 900_000_000, total: offer.download, secondsLeft: 240 };
  await at.changed({ ...missing, setup: { ...emulators, progress } });
  within(conversation).getByText("Installing the Android tools");
  within(conversation).getByText("0.9 of 2.9 GB, 4 min left");
  await at.changed({ ...missing, setup: emulators });
  expect(within(conversation).queryByText("Installing the Android tools")).toBeNull();
});

test("helper status checks again and cancelling an installation from Off never enables support", async () => {
  const at = await start(["devices", "device-helper-settings", "device-tools"]);
  await at.list({ tools: "failed", devices: [] });
  const status = {
    enabled: false,
    tools: [
      { name: "adb", running: true, state: "unknown" },
      { name: "emulator", running: false, state: "missing", required: "30.0.0" },
      { name: "video", running: false, state: "incompatible", installed: "1", required: "2" },
    ],
  };
  await at.reply("devices.helperStatus", result(status));
  await at.user.click(screen.getByRole("button", { name: "Android tools · Off" }));
  screen.getByText("Android bridge · unknown");
  screen.getByText("Emulator · missing");
  screen.getByText("Video helper · incompatible");
  screen.getByText(/Installed 1 · Required 2/);
  await at.user.click(screen.getByRole("button", { name: "Check again" }));
  await at.reply("devices.helperStatus", refusal("Cannot check"));
  screen.getByText("Cannot check");
  await at.user.click(screen.getByRole("button", { name: "Check again" }));
  await at.reply("devices.helperStatus", result(status));
  await at.user.click(screen.getByRole("button", { name: "Set up Android tools" }));
  await at.reply("devices.toolsOffer", result(offer));
  await at.user.click(screen.getByRole("button", { name: "Accept and install" }));
  await at.reply("devices.installTools", result({}));
  await at.changed({
    tools: "failed",
    devices: [],
    setup: { for: "emulators", progress: { received: 0, total: 100 } },
  });
  await at.user.click(screen.getByRole("button", { name: "Cancel" }));
  await at.reply("devices.cancelTools", result({}));
  await at.changed({ tools: "failed", devices: [] });
  await at.reply("devices.helperStatus", result(status));
  screen.getByRole("button", { name: "Set up Android tools" });
  expect(at.requests("devices.toolsOffer")).toHaveLength(0);
  expect(at.requests("devices.setHelpers")).toHaveLength(0);
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
});

test("the switch follows confirmed support even when cleanup fails after turning it off", async () => {
  const at = await start(["devices", "device-helper-settings"]);
  await at.list({ tools: "ready", devices: [] });
  await at.reply("devices.helperStatus", result({ enabled: true, tools: [] }));
  await at.user.click(screen.getByRole("button", { name: "Android tools" }));
  const toggle = () => screen.getByRole("switch", { name: "Android device support" });
  await at.user.click(toggle());
  await at.changed({ tools: "failed", devices: [] });
  expect(at.requests("devices.setHelpers").map(({ params }) => params)).toEqual([
    { enabled: false },
  ]);
  await at.reply("devices.setHelpers", refusal("Could not restore a phone"));
  await at.reply("devices.helperStatus", result({ enabled: false, tools: [] }));
  screen.getByText("Could not restore a phone");
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await at.user.click(toggle());
  expect(at.requests("devices.setHelpers").map(({ params }) => params)).toEqual([
    { enabled: true },
  ]);
  await at.reply("devices.setHelpers", result({ enabled: true, tools: [] }));
  expect(toggle().getAttribute("aria-checked")).toBe("true");
});
