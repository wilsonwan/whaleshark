import type { Device, DeviceList } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory, showView } from "../history";
import { resetToolTabs } from "../test/app";
import { phone, pixel, startApp, tablet } from "../test/devices";
import { flush, result } from "../test/server";
import { resetBuildChoices } from "./chosen";
import { moveDevicesOut } from "./moved-out";

beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
  resetBuildChoices();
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

test("the latest device tells how the build opened after an earlier failure", async () => {
  const failed = withBuild(pixel, "failed", "The device has too little space left.");
  const at = await start(listOf(failed, tablet));
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel Tablet/ }));
  await at.answer(result({ device: tablet.id }));
  await at.changed(listOf(failed, withBuild(tablet, "installing")));
  expect(button("Installing")).toBeTruthy();
  await at.changed(listOf(failed, withBuild(tablet, "open")));
  expect(card().textContent).toContain("Open on Pixel Tablet");
  expect(button("Show")).toBeTruthy();

  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel 9/ }));
  await at.answer(result({ device: pixel.id }));
  await at.changed(listOf(failed, withBuild(tablet, "open")));
  expect(card().textContent).toContain("The device has too little space left.");
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel Tablet.*Show/ }));
  expect(at.asked()).toEqual([]);
});

async function openOn(other: Device, target: Device, returned: string, ...earlier: Device[]) {
  const at = await start(listOf(...earlier, withBuild(other, "open"), target));
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: new RegExp(target.name) }));
  await at.answer(result({ device: returned }));
  return at;
}

test("a later installation from another client shows its failure", async () => {
  const at = await openOn(phone, pixel, pixel.id);
  const open = withBuild(pixel, "open");
  await at.changed(listOf(open, tablet));
  expect(card().textContent).toContain("Open on Pixel 9");
  await at.changed(listOf(open, withBuild(tablet, "installing")));
  expect(card().textContent).toContain("Installing on Pixel Tablet");
  await at.changed(listOf(open, withBuild(tablet, "failed", "No space.")));
  expect(card().textContent).toContain("No space.");
  expect(button("Show")).toBeNull();
});

test("a failed start returns to the stopped emulator", async () => {
  const earlier = withBuild(tablet, "failed", "Earlier error.");
  const at = await openOn(phone, off, pixel.id, earlier);
  const open = withBuild(phone, "open");
  await at.changed(listOf(earlier, open, withBuild(pixel, "starting")));
  await at.changed(listOf(earlier, open, withBuild(off, "failed", "The device did not start.")));
  expect(card().textContent).toContain("The device did not start.");
});

test("a queued emulator keeps the build when its running id arrives", async () => {
  const failed = withBuild(
    { ...pixel, id: "emulator-5558", name: "Small" },
    "failed",
    "Earlier error.",
  );
  const at = await openOn(phone, off, off.id, failed);
  const open = withBuild(phone, "open");
  await at.changed(
    listOf(failed, open, tablet, withBuild({ ...off, waitsFor: tablet.id }, "starting")),
  );
  expect(card().textContent).toContain("Waits until Pixel Tablet stops");
  const running = { id: item.build, seq: 2 };
  await at.changed(listOf(failed, open, { ...pixel, build: { ...running, state: "installing" } }));
  expect(button("Installing")).toBeTruthy();
  await at.changed(listOf(failed, open, { ...pixel, build: { ...running, state: "open" } }));
  expect(card().textContent).toContain("Open on Pixel 9");
  expect(button("Show")).toBeTruthy();
});

async function leaveAndReturn(
  at: Awaited<ReturnType<typeof start>>,
  list: DeviceList,
  away?: () => Promise<void>,
) {
  const session = currentView(getHistory());
  await act(async () => showView({ kind: "new" }));
  expect(screen.queryByRole("region", { name: "Build of Pantry" })).toBeNull();
  await away?.();
  await act(async () => showView(session));
  if (at.fake.waiting().includes("timeline.subscribe")) await at.timeline(item);
  await screen.findByRole("region", { name: "Build of Pantry" });
  if (at.fake.waiting().includes("devices.list")) await at.list(list);
}

test("returning after a remote installation shows its result until another device is chosen", async () => {
  const at = await openOn(phone, pixel, pixel.id);
  const first: Device = { ...pixel, build: { id: item.build, state: "open", seq: 1 } };
  await at.changed(listOf(first, tablet));
  expect(card().textContent).toContain("Open on Pixel 9");
  const failed: Device = {
    ...tablet,
    build: { id: item.build, state: "failed", seq: 2, problem: "No space." },
  };
  await leaveAndReturn(at, listOf(first, failed));
  expect(card().textContent).toContain("No space.");
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel 9.*Show/ }));
  expect(card().textContent).toContain("Open on Pixel 9");
  await at.changed(listOf(first, { ...tablet, build: { ...failed.build!, seq: 3 } }));
  expect(card().textContent).toContain("No space.");
});

test("a queued installation can fail while the session is closed", async () => {
  const at = await openOn(phone, off, off.id);
  const open = withBuild(phone, "open");
  await at.changed(listOf(open, tablet, withBuild({ ...off, waitsFor: tablet.id }, "starting")));
  const list = listOf(open, withBuild(pixel, "failed", "Installation failed."));
  await leaveAndReturn(at, list, async () => {
    await at.changed(listOf(open, withBuild(pixel, "installing")));
    await at.changed(list);
  });
  expect(card().textContent).toContain("Installation failed.");
});

test("returning to a session keeps a refused request until another selection", async () => {
  const list = listOf(withBuild(phone, "open"), off);
  const at = await start(list);
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel 9/ }));
  await at.answer({ outcome: "error", code: "failed", message: "Not enough memory." });
  expect(card().textContent).toContain("Not enough memory.");
  await leaveAndReturn(at, list);
  expect(card().textContent).toContain("Not enough memory.");
  await at.user.click(button("Show")!);
  expect(card().textContent).toContain("Open on Pixel 6");
});

test("Show goes away when the only phone goes offline", async () => {
  const at = await start(listOf(withBuild(phone, "open")));
  expect(button("Show")).toBeTruthy();
  await at.changed(listOf(withBuild({ ...phone, state: "offline" }, "open")));
  expect(button("Show")).toBeNull();
  expect(card().textContent).toContain("Quick add");
  expect(button("Open here")).toBeTruthy();
});

test("an offline installation leaves the other device available to install on", async () => {
  const at = await start(listOf(withBuild(phone, "open"), pixel));
  await at.changed(listOf(withBuild({ ...phone, state: "offline" }, "open"), pixel));
  expect(button("Show")).toBeNull();
  expect(button("Choose a device")).toBeTruthy();
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel 9/ }));
  expect(at.asked()).toEqual([{ build: item.build, device: pixel.id }]);
});

test("returning to the session keeps the last failed attempt", async () => {
  const earlier = withBuild(tablet, "failed", "Earlier error.");
  const at = await openOn(pixel, phone, phone.id, earlier);
  const list = listOf(earlier, withBuild(pixel, "open"), withBuild(phone, "failed", "No space."));
  await at.changed(list);
  expect(card().textContent).toContain("No space.");
  await leaveAndReturn(at, list);
  expect(card().textContent).toContain("No space.");
});

test("showing another open installation lets the person reinstall it", async () => {
  const at = await openOn(pixel, phone, phone.id);
  await at.changed(listOf(withBuild(pixel, "open"), withBuild(phone, "open")));
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel 9.*Show/ }));
  expect(card().textContent).toContain("Open on Pixel 9");
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel 9.*Install/ }));
  expect(at.asked()).toEqual([{ build: item.build, device: pixel.id }]);
});

test("the only open installation stays available after a failed phone goes offline", async () => {
  const at = await openOn(pixel, phone, phone.id);
  await at.changed(
    listOf(
      withBuild(pixel, "open"),
      withBuild({ ...phone, state: "offline" }, "failed", "No space."),
    ),
  );
  expect(card().textContent).toContain("No space.");
  expect(button("Choose a device")).toBeTruthy();
  await at.user.click(button("Choose a device")!);
  await at.user.click(await screen.findByRole("menuitem", { name: /Pixel 9.*Show/ }));
  expect(at.asked()).toEqual([]);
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

test("Android builds cannot be opened on a Linux desktop", async () => {
  await start(
    listOf(pixel, {
      ...pixel,
      id: "desktop/one",
      kind: "desktop",
      platform: "linux",
      session: "s1",
    }),
    ["devices", "builds", "agent-desktops"],
  );
  expect(button("Choose a device")).toBeNull();
});
