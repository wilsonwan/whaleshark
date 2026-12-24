import {
  decodeDeviceAnswer,
  encodeDevicePicture,
  encodeDeviceSize,
  type Device,
  type DeviceList,
  type Params,
} from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history";
import type { Desktop } from "../desktop";
import { fakeMachines, localSummary } from "../test/machines";
import { createWorkspace, renderApp, resetToolTabs } from "../test/app";
import { connectedState, fakeServer, flush, machine, result, sessionEntity } from "../test/server";

const pixel: Device = {
  id: "emulator-5554",
  name: "Pixel 9",
  kind: "emulator",
  platform: "android",
  version: "17",
  state: "ready",
};
const tablet: Device = { ...pixel, id: "emulator-5556", name: "Pixel Tablet", version: "16" };
const drawImage = vi.fn();

beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
  drawImage.mockClear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1080, height: 2400, close() {} }));
});
afterEach(() => vi.unstubAllGlobals());

async function start(features = ["devices"]) {
  const state = connectedState(1, "0.0.0", features);
  const fake = fakeServer(state);
  const machines = fakeMachines([localSummary(state)]);
  machines.part.server = () => fake.server;
  const desktop: Desktop = { server: fake.server, machines: machines.part };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ workspace, desktop });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => {
    fake.subscribed(1, {
      epoch: "e",
      seq: 3,
      reset: true,
      entities: [
        machine("office", 1),
        { kind: "project", id: "p1", seq: 2, data: { name: "pantry", path: "/p" } } as never,
        sessionEntity("s1", 3),
      ],
    });
    await flush();
  });
  const id = await waitFor(() => {
    const [session] = workspace.source.getState()?.sessions ?? [];
    expect(session).toBeDefined();
    return session!.id;
  });
  await act(async () => showView({ kind: "session", id }));
  const requests = (method: string) => fake.requests.filter((each) => each.method === method);
  return {
    fake,
    user,
    requests,
    async list(list: DeviceList) {
      await act(async () => {
        fake.replyTo("devices.list", result(list));
        await flush();
      });
    },
    async changed(list: DeviceList) {
      await act(async () =>
        fake.emit({ kind: "event", connection: 1, name: "devices.changed", data: list }),
      );
    },
    async attached() {
      const params = await waitFor(() => {
        const request = requests("devices.attach")[0];
        expect(request).toBeDefined();
        return request!.params as Params<"devices.attach">;
      });
      await act(async () => {
        fake.replyTo("devices.attach", result({}));
        await flush();
      });
      return params;
    },
    async frames(transfer: number, ...frames: Uint8Array[]) {
      await act(async () => {
        for (const bytes of frames)
          fake.frame({ kind: "data", machine: "local", connection: 1, transfer, bytes });
        await flush();
      });
    },
  };
}

async function openTab(user: Awaited<ReturnType<typeof start>>["user"]) {
  if (!screen.queryByRole("heading", { name: "Open beside the session" }))
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
  await user.click(await screen.findByRole("button", { name: /^Device/ }));
}

test("a server without devices has no tab for them", async () => {
  const { user } = await start([]);
  await user.click(screen.getByRole("button", { name: "Tools pane" }));
  await screen.findByRole("heading", { name: "Open beside the session" });
  expect(screen.queryByRole("button", { name: /^Device/ })).toBeNull();
});

test("the only device is shown at once, each frame is confirmed, and closing the tab ends it", async () => {
  const at = await start();
  await openTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { device, transfer, quality } = await at.attached();
  expect([device, quality]).toEqual([pixel.id, "still"]);
  const image = { isFull: true, isImage: true, time: 1, bytes: new Uint8Array(20).fill(7) };
  const [first, second] = encodeDevicePicture(image, 12);
  await at.frames(transfer, encodeDeviceSize(1080, 2400), first!, second!);
  expect(drawImage).toHaveBeenCalledOnce();
  expect(at.fake.sendData.mock.calls.map(([, bytes]) => decodeDeviceAnswer(bytes))).toEqual([
    { type: "confirm", received: 5 },
    { type: "confirm", received: 27 },
    { type: "confirm", received: 36 },
  ]);
  const canvas = screen.getByRole<HTMLCanvasElement>("img", { name: "Screen of Pixel 9" });
  expect([canvas.width, canvas.height]).toEqual([1080, 2400]);

  await at.user.click(screen.getByRole("button", { name: "Close Device" }));
  expect(at.requests("devices.detach").map(({ params }) => params)).toEqual([{ transfer }]);
  expect(at.requests("devices.unwatch")).toHaveLength(1);
});

test("several devices are listed, one is chosen, and the list comes back when it is gone", async () => {
  const at = await start();
  await openTab(at.user);
  await at.list({ tools: "ready", devices: [pixel, { ...tablet, state: "starting" }] });
  await at.user.click(await screen.findByRole("button", { name: /Show all devices/ }));
  const rows = within(screen.getByRole("list", { name: "Devices" })).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    "Pixel 9Android 17",
    "Pixel TabletAndroid 16 · Starting",
  ]);
  expect(screen.queryByRole("button", { name: "Pixel Tablet" })).toBeNull();
  await at.changed({ tools: "ready", devices: [pixel, tablet] });
  await at.user.click(screen.getByRole("button", { name: "Pixel Tablet" }));
  screen.getByRole("img", { name: "Screen of Pixel Tablet" });
  await at.changed({ tools: "ready", devices: [] });
  screen.getByText("No emulator runs on this computer");
});

test("a screen that cannot be shown says so, and can be tried again", async () => {
  const at = await start();
  await openTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { transfer } = await at.attached();
  await act(async () =>
    at.fake.emit({
      kind: "event",
      connection: 1,
      name: "devices.ended",
      data: { transfer, reason: "failed" },
    }),
  );
  screen.getByText("The screen cannot be shown");
  await at.user.click(screen.getByRole("button", { name: "Try again" }));
  expect((await at.attached()).transfer).toBe(transfer - 1);
});

test("a stream that breaks too often is closed before the screen says so", async () => {
  const at = await start();
  await openTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const transfers: number[] = [];
  const torn = Uint8Array.of(3, 1);
  while (!screen.queryByText("The screen cannot be shown")) {
    expect(transfers.length).toBeLessThan(10);
    const { transfer } = await at.attached();
    transfers.push(transfer);
    await at.frames(transfer, torn);
  }
  expect(at.requests("devices.detach").map(({ params }) => params)).toEqual(
    transfers.map((transfer) => ({ transfer })),
  );
  const answers = at.fake.sendData.mock.calls.length;
  await at.frames(transfers.at(-1)!, torn);
  expect(at.fake.sendData).toHaveBeenCalledTimes(answers);
});

test("a computer without Android tools, and one whose tools do not answer, say so", async () => {
  const at = await start();
  await openTab(at.user);
  await at.list({ tools: "missing", devices: [] });
  screen.getByText("There are no Android tools on this computer yet");
  await at.changed({ tools: "failed", devices: [] });
  screen.getByText("The Android tools on this computer do not answer");
});
