import type { Device, DeviceList } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { resetToolTabs } from "../test/app";
import { phone, pixel, startApp, tablet } from "../test/devices";
import { flush, result } from "../test/server";
import { moveDevicesOut } from "./moved-out";

beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
  moveDevicesOut(null);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

const item = {
  id: "i1",
  seq: 1,
  rev: 1,
  time: 1700000000000,
  kind: "build",
  build: "build-1",
  name: "Pantry",
  about: "Quick add",
  platform: "android",
  app: "com.example.pantry",
  size: 14_000_000,
  state: "ready",
};
const off: Device = { ...pixel, id: "avd:Pixel_9", state: "off" };
const listOf = (...devices: Device[]): DeviceList => ({
  tools: "ready",
  devices,
  emulators: { atOnce: 1, memory: 0 },
});
const withBuild = (device: Device, state: string, problem?: string) =>
  ({ ...device, build: { id: item.build, state, ...(problem && { problem }) } }) as Device;

const card = () => screen.getByRole("region", { name: "Build of Pantry" });
const button = (name: string) => within(card()).queryByRole("button", { name });

async function start(list: DeviceList, features = ["devices", "device-start", "builds"]) {
  const at = await startApp(features);
  await at.timeline(item);
  await screen.findByRole("region", { name: "Build of Pantry" });
  if (features.includes("builds")) await at.list(list);
  const answer = async (reply: RequestOutcome) => {
    await act(async () => {
      at.fake.replyTo("devices.openBuild", reply);
      await flush();
    });
  };
  const asked = () => at.requests("devices.openBuild").map(({ params }) => params);
  return { ...at, answer, asked };
}

test("a build is opened on the device that fits, and the card says how far it is", async () => {
  const at = await start(listOf(off));
  expect(card().textContent).toMatch(/Pantry.*Quick add/);
  expect(button("Choose a device")).toBeNull();
  expect(screen.queryByRole("tab", { name: "Device" })).toBeNull();

  await at.user.click(button("Open here")!);
  expect(at.asked()).toEqual([{ build: "build-1" }]);
  const starting: Device = { ...pixel, state: "starting" };
  await at.changed(listOf(withBuild(starting, "starting")));
  await at.answer(result({ device: pixel.id }));
  expect(await screen.findByRole("tab", { name: "Device" })).toBeTruthy();
  expect(card().textContent).toContain("Starting Pixel 9, up to a minute");
  await at.user.click(button("Starting")!);
  expect(at.asked()).toEqual([]);

  await at.changed(listOf(withBuild(pixel, "installing")));
  expect(card().textContent).toContain("Installing on Pixel 9");
  await at.changed(listOf(withBuild(pixel, "open")));
  expect(card().textContent).toContain("Open on Pixel 9");
  await at.user.click(screen.getByRole("button", { name: "Close Device" }));
  await at.user.click(button("Show")!);
  expect(await screen.findByRole("tab", { name: "Device" })).toBeTruthy();
});

test("a build that waits says for what", async () => {
  await start(
    listOf(pixel, withBuild({ ...tablet, state: "off", waitsFor: pixel.id }, "starting")),
  );
  expect(card().textContent).toContain("Waits until Pixel 9 stops");
});

test("a build on two devices tells of the one that is on its way", async () => {
  const waiting = withBuild({ ...tablet, state: "off", waitsFor: pixel.id }, "starting");
  await start(listOf(withBuild(pixel, "open"), waiting));
  expect(card().textContent).toContain("Waits until Pixel 9 stops");
});

test("the person chooses among several devices, and opens it there again", async () => {
  const unreachable: Device = { ...phone, id: "phone-2", name: "Old phone", state: "offline" };
  const at = await start(listOf(withBuild(pixel, "open"), off, phone, unreachable));
  await at.user.click(button("Choose a device")!);
  const entries = (await screen.findAllByRole("menuitem")).map(({ textContent }) => textContent);
  expect(entries).toEqual([
    "Pixel 9Install and open it again",
    "Pixel 9Android 17",
    "Pixel 6Android 17 over Wi-Fi",
  ]);
  await at.user.click(screen.getByRole("menuitem", { name: /Pixel 6/ }));
  expect(at.asked()).toEqual([{ build: "build-1", device: phone.id }]);
});

test("a build that was not opened says why, and can be opened again", async () => {
  const at = await start(
    listOf(withBuild(pixel, "failed", "The device has too little space left.")),
  );
  expect(card().textContent).toContain("The device has too little space left.");
  await at.user.click(button("Open here")!);
  const message = "There is no device yet that can open it.";
  await at.answer({ outcome: "error", code: "failed", message });
  await waitFor(() => expect(card().textContent).toContain("There is no device yet"));
  expect(await screen.findByRole("tab", { name: "Device" })).toBeTruthy();
});

test("a build that is not there any more, or a server that opens none, has no button", async () => {
  const at = await start(listOf(pixel));
  await act(async () => {
    at.fake.emit({
      kind: "event",
      connection: 1,
      name: "timeline.changed",
      data: {
        session: "s1",
        epoch: "t",
        previous: 1,
        seq: 2,
        items: [{ ...item, rev: 2, state: "replaced" }],
      },
    } as never);
    await flush();
  });
  await waitFor(() => expect(card().textContent).toContain("Pantry · There is a newer build."));
  expect(within(card()).queryAllByRole("button")).toEqual([]);
  expect(at.requests("devices.unwatch")).toHaveLength(1);
});

test("a server that opens no builds is not asked for devices by the card", async () => {
  const at = await start(listOf(), ["devices"]);
  expect(within(card()).queryAllByRole("button")).toEqual([]);
  expect(at.requests("devices.list")).toEqual([]);
});
