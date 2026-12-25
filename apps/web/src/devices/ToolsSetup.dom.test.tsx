import type { DeviceSetup, MethodName } from "@whaleshark/protocol";
import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { resetToolTabs } from "../test/app";
import { openDeviceTab, startApp } from "../test/devices";
import { flush, result } from "../test/server";
import { inSize, timeLeft } from "./words";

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
