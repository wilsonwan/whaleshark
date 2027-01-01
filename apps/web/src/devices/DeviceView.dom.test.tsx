import {
  decodeDeviceAnswer,
  decodeDeviceInput,
  encodeDevicePause,
  encodeDevicePicture,
  encodeDeviceSize,
  type Device,
  type Params,
} from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { chooseDevice, resetDeviceChoices } from "./chosen";
import { moveDevicesOut } from "./moved-out";
import { handledShortcut } from "../test/keys";
import { resetToolTabs } from "../test/app";
import { agentWith } from "../test/agents";
import { showView } from "../history";
import { openDeviceTab, phone, pixel, startApp, tablet } from "../test/devices";
import { flush, result, sessionEntity } from "../test/server";

const drawImage = vi.fn();

beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
  resetDeviceChoices();
  moveDevicesOut(null);
  drawImage.mockClear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1080, height: 2400, close() {} }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("a server without devices has no tab for them", async () => {
  const { user } = await startApp([]);
  await user.click(screen.getByRole("button", { name: "Tools pane" }));
  await screen.findByRole("heading", { name: "Open beside the session" });
  expect(screen.queryByRole("button", { name: /^Device/ })).toBeNull();
});

test("the only device is shown at once, each frame is confirmed, and closing the tab ends it", async () => {
  const at = await startApp();
  await openDeviceTab(at.user);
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
  const at = await startApp();
  await openDeviceTab(at.user);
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
  const at = await startApp();
  await openDeviceTab(at.user);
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
  const at = await startApp();
  await openDeviceTab(at.user);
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
  const at = await startApp();
  await openDeviceTab(at.user);
  await at.list({ tools: "missing", devices: [] });
  screen.getByText("There are no Android tools on this computer yet");
  await at.changed({ tools: "failed", devices: [] });
  screen.getByText("The Android tools on this computer do not answer");
});

class QuickDecoder {
  state = "unconfigured";
  decodeQueueSize = 0;
  readonly #output: (frame: object) => void;
  constructor({ output }: { output: (frame: object) => void }) {
    this.#output = output;
  }
  configure() {
    this.state = "configured";
  }
  decode() {
    this.draw(576, 1280);
  }
  draw(displayWidth: number, displayHeight: number) {
    this.#output({ displayWidth, displayHeight, close() {} });
  }
  close() {
    this.state = "closed";
  }
}

const videoFrames = encodeDevicePicture(
  {
    isFull: true,
    isImage: false,
    time: 1,
    bytes: Uint8Array.of(0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x29, 9, 0, 0, 1, 0x65, 1),
  },
  1_000,
);

test("Back, Home, turning and the keyboard reach the device while its video shows", async () => {
  vi.stubGlobal("VideoDecoder", QuickDecoder);
  vi.stubGlobal("EncodedVideoChunk", class {});
  const at = await startApp(["devices", "device-input"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { transfer, quality } = await at.attached();
  expect(quality).toBe("high");
  const back = screen.getByRole<HTMLButtonElement>("button", { name: "Back" });
  expect(back.disabled).toBe(true);
  expect(screen.queryByRole("textbox", { name: "Type on Pixel 9" })).toBeNull();
  await at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  at.fake.sendData.mockClear();
  await at.user.click(back);
  await at.user.click(screen.getByRole("button", { name: "Home" }));
  await at.user.click(screen.getByRole("button", { name: "Turn the device" }));
  await at.user.type(screen.getByRole("textbox", { name: "Type on Pixel 9" }), "a{Enter}");
  expect(at.fake.sendData.mock.calls.map(([to, bytes]) => [to, decodeDeviceInput(bytes)])).toEqual([
    [transfer, { type: "key", key: "back" }],
    [transfer, { type: "key", key: "home" }],
    [transfer, { type: "rotate" }],
    [transfer, { type: "text", text: "a" }],
    [transfer, { type: "key", key: "enter" }],
  ]);
  const field = screen.getByRole("textbox", { name: "Type on Pixel 9" });
  at.fake.sendData.mockClear();
  act(() => {
    at.fake.frame({
      kind: "data",
      machine: "local",
      connection: 1,
      transfer,
      bytes: encodeDevicePause(),
    });
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(at.fake.sendData.mock.calls.map(([, bytes]) => decodeDeviceAnswer(bytes))).toEqual([
    { type: "confirm", received: expect.any(Number) },
  ]);
  screen.getByText("Waiting for the picture");
  expect(back.disabled).toBe(true);
  expect(screen.queryByRole("textbox", { name: "Type on Pixel 9" })).toBeNull();
  await at.frames(transfer, encodeDeviceSize(576, 1280));
  expect(back.disabled).toBe(true);
  await at.frames(transfer, ...videoFrames);
  expect(back.disabled).toBe(false);
  at.fake.sendData.mockClear();
  await at.user.keyboard("b");
  expect(at.fake.sendData.mock.calls.map(([, bytes]) => decodeDeviceInput(bytes))).toEqual([
    { type: "text", text: "b" },
  ]);
  await at.frames(transfer, encodeDevicePause());
  const close = screen.getByRole("button", { name: "Close Device" });
  close.focus();
  await at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  expect(document.activeElement).toBe(close);
  screen.getByRole("textbox", { name: "Type on Pixel 9" }).focus();
  await at.frames(transfer, encodeDevicePause());
  close.focus();
  close.blur();
  await at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  expect(document.activeElement).toBe(document.body);
});

test("turning pauses touches until the landscape picture draws", async () => {
  const pending: QuickDecoder[] = [];
  class DelayedDecoder extends QuickDecoder {
    override decode() {
      pending.push(this);
    }
  }
  vi.stubGlobal("VideoDecoder", DelayedDecoder);
  vi.stubGlobal("EncodedVideoChunk", class {});
  const at = await startApp(["devices", "device-input"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { transfer } = await at.attached();
  await at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  await at.frames(transfer, encodeDeviceSize(1280, 576));
  act(() => pending.shift()!.draw(576, 1280));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(true);
  await at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  const portrait = pending.shift()!;
  act(() => portrait.draw(576, 1280));
  const canvas = screen.getByRole("img", { name: "Screen of Pixel 9" });
  canvas.setPointerCapture = vi.fn();
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 200);
  at.fake.sendData.mockClear();
  fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 50, clientY: 100 });
  act(() => {
    at.fake.frame({
      kind: "data",
      machine: "local",
      connection: 1,
      transfer,
      bytes: encodeDeviceSize(1280, 576),
    });
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 50, clientY: 100 });
  });
  act(() => portrait.draw(576, 1280));
  const tap = () =>
    fireEvent.pointerDown(canvas, { pointerId: 2, button: 0, clientX: 50, clientY: 100 });
  const inputs = () =>
    at.fake.sendData.mock.calls.map(([, bytes]) => decodeDeviceInput(bytes)).filter(Boolean);
  tap();
  expect(inputs()).toMatchObject([{ phase: "down" }, { phase: "cancel" }]);
  await at.frames(transfer, ...videoFrames);
  tap();
  expect(inputs()).toHaveLength(2);
  act(() => pending.shift()!.draw(1280, 576));
  tap();
  expect(inputs().at(2)).toMatchObject({ phase: "down" });
  act(() => {
    for (const bytes of [encodeDeviceSize(576, 1280), ...videoFrames])
      at.fake.frame({ kind: "data", machine: "local", connection: 1, transfer, bytes });
    pending.shift()!.draw(576, 1280);
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 60, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 2, clientX: 60, clientY: 100 });
  });
  tap();
  expect(inputs().slice(3)).toMatchObject([{ phase: "cancel" }, { phase: "down" }]);
});

test("a broken decoder suspends controls until another picture draws", async () => {
  vi.stubGlobal("VideoDecoder", QuickDecoder);
  vi.stubGlobal("EncodedVideoChunk", class {});
  const at = await startApp(["devices", "device-input"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { transfer } = await at.attached();
  await at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  const back = screen.getByRole<HTMLButtonElement>("button", { name: "Back" });
  expect(back.disabled).toBe(false);
  const canvas = screen.getByRole("img", { name: "Screen of Pixel 9" });
  canvas.setPointerCapture = vi.fn();
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 200);
  at.fake.sendData.mockClear();
  fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 50, clientY: 100 });
  const broken = encodeDevicePicture(
    { isFull: true, isImage: false, time: 2, bytes: Uint8Array.of(1) },
    1_000,
  );
  await at.frames(transfer, ...broken);
  expect(
    at.fake.sendData.mock.calls.map(([, bytes]) => decodeDeviceInput(bytes)).filter(Boolean),
  ).toMatchObject([
    { type: "touch", phase: "down", finger: 0 },
    { type: "touch", phase: "cancel", finger: 0 },
  ]);
  expect(back.disabled).toBe(true);
  screen.getByText("Waiting for the picture");
  await at.frames(transfer, ...videoFrames);
  expect(back.disabled).toBe(false);
});

test("typing resumes after returning to the device tab", async () => {
  vi.stubGlobal("VideoDecoder", QuickDecoder);
  vi.stubGlobal("EncodedVideoChunk", class {});
  const at = await startApp(["devices", "device-input"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { transfer } = await at.attached();
  await at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  await at.user.type(screen.getByRole("textbox", { name: "Type on Pixel 9" }), "a");
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.queryByRole("textbox", { name: "Type on Pixel 9" })).toBeNull();
  visible.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  const next = await at.attached();
  await at.frames(next.transfer, encodeDeviceSize(576, 1280));
  screen.getByText("Waiting for the picture");
  expect(screen.queryByRole("textbox", { name: "Type on Pixel 9" })).toBeNull();
  await at.frames(next.transfer, ...videoFrames);
  at.fake.sendData.mockClear();
  await at.user.keyboard("b");
  expect(at.fake.sendData.mock.calls.map(([, bytes]) => decodeDeviceInput(bytes))).toEqual([
    { type: "text", text: "b" },
  ]);
});

test("a server that takes no input has no buttons for it", async () => {
  const at = await startApp();
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  await at.attached();
  screen.getByRole("img", { name: "Screen of Pixel 9" });
  expect(screen.queryByRole("button", { name: "Turn the device" })).toBeNull();
});

test("a picture of the screen goes into the message, and one that does not come says so", async () => {
  const at = await startApp();
  const agents = [agentWith("fake", { images: true })];
  await act(async () => {
    while (at.fake.waiting().includes("agents.list")) {
      at.fake.replyTo("agents.list", result({ agents }));
      await flush();
    }
  });
  at.fake.upload.mockReturnValue(new Promise(() => {}));
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  await at.attached();
  const camera = await screen.findByRole("button", { name: "Add a picture to your message" });
  await at.user.click(camera);
  const taken = at.requests("devices.attach").at(-1)!.params as Params<"devices.attach">;
  expect(taken.quality).toBe("still");
  const image = { isFull: true, isImage: true, time: 1, bytes: new Uint8Array(20).fill(7) };
  await at.frames(taken.transfer, encodeDeviceSize(1080, 2400), ...encodeDevicePicture(image, 99));
  await screen.findByRole("group", { name: /^Screen of Pixel 9.png, 20 bytes/ });
  expect(at.requests("devices.detach").map(({ params }) => params)).toEqual([
    { transfer: taken.transfer },
  ]);

  await at.user.click(camera);
  const refused = at.requests("devices.attach").at(-1)!.params as Params<"devices.attach">;
  await act(async () => {
    at.fake.emit({
      kind: "event",
      connection: 1,
      name: "devices.ended",
      data: { transfer: refused.transfer, reason: "failed" },
    });
    await flush();
  });
  screen.getByText("The picture of the device did not come.");
});

/** A frame stands in for the second window, as it too has a document of its own. */
function secondWindow() {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const own = frame.contentWindow!;
  const page = own.document;
  vi.spyOn(
    page.createElement("canvas").constructor.prototype as HTMLCanvasElement,
    "getContext",
  ).mockReturnValue({ drawImage } as never);
  const close = vi.fn(() => void own.dispatchEvent(new Event("pagehide")));
  own.close = close;
  const open = vi.spyOn(window, "open").mockReturnValue(own);
  return { page, own, close, open, inside: within(page.body) };
}

async function movedOut(features: string[] = []) {
  const second = secondWindow();
  const at = await startApp(["devices", "device-input", ...features]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { transfer } = await at.attached();
  await at.user.click(screen.getByRole("button", { name: "Open in a window of its own" }));
  expect(at.requests("devices.detach").map(({ params }) => params)).toEqual([{ transfer }]);
  if (!features.includes("agent-desktops")) await at.list({ tools: "ready", devices: [pixel] });
  await second.inside.findByRole("img", { name: "Screen of Pixel 9" });
  expect(screen.queryByRole("img", { name: "Screen of Pixel 9" })).toBeNull();
  return { ...at, ...second };
}

test.each([
  tablet,
  {
    kind: "desktop",
    name: "Work",
    id: "desktop/1",
    session: "s1",
    platform: "linux",
    state: "ready",
  },
] satisfies Device[])("the existing window can switch to $name", async (next) => {
  const at = await movedOut(["agent-desktops"]);
  await at.attached();
  await openDeviceTab(at.user);
  await at.changed({ tools: "ready", devices: [pixel, next] });
  await at.user.click(
    next.kind === "desktop"
      ? screen.getByRole("button", { name: "Linux desktop", description: "Watch this session" })
      : screen.getByRole("button", { name: next.name }),
  );
  expect((await at.attached()).device).toBe(next.id);
  await at.user.click(screen.getByRole("button", { name: "Open in a window of its own" }));
  await at.inside.findByRole("img", { name: "Screen of " + next.name });
  expect(at.inside.queryByRole("img", { name: "Screen of Pixel 9" })).toBeNull();
  expect((await at.attached()).device).toBe(next.id);
  expect(at.open).toHaveBeenCalledOnce();
  expect(at.requests("devices.stop")).toHaveLength(0);
});

test("the device moves into a window of its own and back beside the conversation", async () => {
  const at = await movedOut();
  expect(at.open.mock.calls[0]![0]).toBe("about:blank");
  expect(at.page.title).toBe("Device · Whaleshark");
  expect(at.page.documentElement.dataset.mode).toBe(document.documentElement.dataset.mode);
  await act(async () => showView({ kind: "new" }));
  expect(at.close).not.toHaveBeenCalled();
  await at.user.click(at.inside.getByRole("button", { name: "Back beside the conversation" }));
  expect(at.close).toHaveBeenCalledOnce();
  await at.list({ tools: "ready", devices: [pixel] });
  await screen.findByRole("img", { name: "Screen of Pixel 9" });
});

test("closing the window ends the view, and the tab says where the device is until then", async () => {
  const at = await movedOut();
  await openDeviceTab(at.user);
  screen.getByText("The device has a window of its own");
  await act(async () => at.own.dispatchEvent(new Event("pagehide")));
  expect(screen.queryByText("The device has a window of its own")).toBeNull();
  expect(at.requests("devices.detach")).toHaveLength(2);
});

test("under the device stands what the agent does, and the person can give the device back", async () => {
  const at = await startApp(["devices", "device-input", "device-use"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  await at.attached();
  const used = (use: Device["use"]) =>
    at.changed({ tools: "ready", devices: [{ ...pixel, ...(use && { use }) }] });
  await used({ session: "s1", act: "type" });
  screen.getByText("types");
  screen.getByText("The agent uses the device");
  expect(screen.queryByRole("button", { name: "Give back" })).toBeNull();

  await used({ session: "s1", person: {} });
  screen.getByText("The agent waits while you use it");
  await used({ session: "s1", person: { goesOnIn: 9 } });
  screen.getByText("goes on in 9 s");
  screen.getByText("The agent goes on soon");
  await at.user.click(screen.getByRole("button", { name: "Give back" }));
  expect(at.requests("devices.giveBack").map(({ params }) => params)).toEqual([
    { device: pixel.id },
  ]);
  await used({ session: "s1" });
  screen.getByText("uses the device");
  await used(undefined);
  expect(screen.queryByText("uses the device")).toBeNull();
});

test("Give back is hidden during installation and returns when the build opens", async () => {
  const at = await startApp(["devices", "device-input", "device-use", "builds"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  await at.attached();
  const use = { session: "s1", person: {} };
  const show = (state: "installing" | "open") =>
    at.changed({ tools: "ready", devices: [{ ...pixel, use, build: { id: "build-1", state } }] });
  await show("installing");
  screen.getByText("The agent waits while you use it");
  expect(screen.queryByRole("button", { name: "Give back" })).toBeNull();
  await show("open");
  await at.user.click(screen.getByRole("button", { name: "Give back" }));
  expect(at.requests("devices.giveBack")[0]?.params).toEqual({ device: pixel.id });
});

test("a server that does not say who uses a device has no line for it", async () => {
  const at = await startApp(["devices", "device-input"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [{ ...pixel, use: { session: "s1", act: "tap" } }] });
  await at.attached();
  expect(screen.queryByText("taps")).toBeNull();
});

test("the agent of another session is named, under the device and in the list", async () => {
  const at = await startApp(["devices", "device-use"]);
  await act(async () => {
    at.fake.changed(1, "e", 3, 4, [sessionEntity("s2", 4, { title: "Check the dark colours" })]);
    await flush();
  });
  await openDeviceTab(at.user);
  const use = { session: "s2", act: "tap" } as const;
  await at.list({ tools: "ready", devices: [{ ...pixel, use }] });
  const isSaid = (words: string) =>
    expect(screen.getAllByRole("status").map(({ textContent }) => textContent)).toContain(words);
  isSaid("The agent of “Check the dark colours” uses the device");
  await at.changed({ tools: "ready", devices: [{ ...pixel, use: { session: "s9" } }] });
  isSaid("Another agent uses the device");

  await at.user.click(screen.getByRole("button", { name: /Show all devices/ }));
  const own = { ...tablet, use: { session: "s1" } };
  await at.changed({ tools: "ready", devices: [{ ...pixel, use }, own] });
  const rows = within(screen.getByRole("list", { name: "Devices" })).getAllByRole("listitem");
  expect(rows[0]!.textContent).toContain("Android 17 · “Check the dark colours” uses it");
  expect(rows[1]!.textContent).toContain("Android 16 · the agent uses it");
});

test("emulators start, wait and stop from the list", async () => {
  const at = await startApp(["devices", "device-use", "device-start"]);
  await openDeviceTab(at.user);
  const emulators = { atOnce: 1, memory: 32 * 1024 ** 3 };
  const off: Device = { ...tablet, id: "avd:Tablet", state: "off" };
  const show = (...devices: Device[]) => at.changed({ tools: "ready", devices, emulators });
  const button = (name: string) => screen.getByRole("button", { name });
  const asked = (method: string) => at.requests(method).map(({ params }) => params);
  const answer = (method: "devices.start" | "devices.stop", value: object) =>
    act(async () => {
      at.fake.replyTo(method, result(value));
      await flush();
    });
  const says = (words: string) =>
    expect(screen.getByRole("list", { name: "Devices" }).textContent).toContain(words);
  await at.list({ tools: "ready", devices: [off], emulators });
  says("Android 16 · Off");
  screen.getByText("This computer has 32 GB of memory. Each one needs 4 to 5 GB.");
  await at.user.click(button("Start Pixel Tablet"));
  expect(asked("devices.start")).toEqual([{ device: off.id }]);
  await answer("devices.start", { device: tablet.id });
  await show({ ...tablet, state: "starting" });
  says("Starting");
  await show(pixel, { ...tablet, state: "starting" });
  screen.getByRole("list", { name: "Devices" });
  await show(pixel, tablet);
  screen.getByRole("img", { name: "Screen of Pixel Tablet" });
  await at.user.click(button("Pixel Tablet, Android 16. Show all devices"));

  await show({ ...pixel, use: { session: "s1", act: "tap" } }, { ...off, failure: "start" });
  says("Did not start");
  await at.user.click(button("Stop Pixel 9"));
  says("The agent is testing on it. Stop it?");
  await at.user.click(button("Keep Pixel 9"));
  expect(asked("devices.stop")).toEqual([]);
  await at.user.click(button("Stop Pixel 9"));
  await at.user.click(button("Stop Pixel 9"));
  expect(asked("devices.stop")).toEqual([{ device: pixel.id }]);
  await answer("devices.stop", {});

  await show({ ...pixel, use: { session: "s1" } }, { ...off, waitsFor: pixel.id });
  says("is done with Pixel 9");
  await show(pixel, { ...off, waitsFor: pixel.id });
  says("Waits until Pixel 9 stops");
  await at.user.click(button("Cancel Pixel Tablet"));
  expect(asked("devices.stop").at(-1)).toEqual({ device: off.id });
  await answer("devices.stop", {});
  await at.user.click(button("2"));
  expect(asked("devices.setAtOnce")).toEqual([{ count: 2 }]);
  await show({ ...pixel, state: "off", isStopping: true });
  says("Stopping");
  expect(screen.queryByRole("button", { name: /^(Start|Stop) / })).toBeNull();
});

test.each([true, false])(
  "a queued start opens the selected emulator with stopped id %s",
  async (hasId) => {
    const at = await startApp(["devices", "device-start"]);
    await openDeviceTab(at.user);
    const off: Device = { ...tablet, id: "avd:Tablet", state: "off" };
    const emulators = { atOnce: 1, memory: 0 };
    const other = { ...pixel, id: hasId ? "emulator-5562" : "emulator-5564", name: "Other" };
    await at.list({ tools: "ready", devices: [pixel, off, other], emulators });
    await at.user.click(screen.getByRole("button", { name: "Start Pixel Tablet" }));
    await act(async () => {
      at.fake.replyTo("devices.start", result({ device: off.id }));
      await flush();
    });
    await at.changed({
      tools: "ready",
      devices: [pixel, other, { ...off, waitsFor: other.id }],
      emulators,
    });
    const running = { ...tablet, id: other.id, ...(hasId && { offId: off.id }) };
    await at.changed({
      tools: "ready",
      devices: [pixel, { ...running, state: "starting" }],
      emulators,
    });
    screen.getByRole("list", { name: "Devices" });
    await at.changed({ tools: "ready", devices: [pixel, running], emulators });
    screen.getByRole("img", { name: "Screen of Pixel Tablet" });
  },
);

test("a cancelled selection stays on the list when someone else starts it", async () => {
  const at = await startApp(["devices", "device-start"]);
  await openDeviceTab(at.user);
  const off = { ...tablet, id: "avd:Tablet", state: "off" } as const;
  const emulators = { atOnce: 1, memory: 0 };
  await at.list({ tools: "ready", devices: [off], emulators });
  await at.user.click(screen.getByRole("button", { name: "Start Pixel Tablet" }));
  await act(async () => {
    at.fake.replyTo("devices.start", result({ device: off.id }));
    await flush();
  });
  await at.changed({ tools: "ready", devices: [pixel, { ...off, waitsFor: pixel.id }], emulators });
  await at.user.click(screen.getByRole("button", { name: "Cancel Pixel Tablet" }));
  await at.changed({ tools: "ready", devices: [pixel, off], emulators });
  await act(async () => {
    at.fake.replyTo("devices.stop", result({}));
    await flush();
  });
  await at.changed({ tools: "ready", devices: [pixel, { ...tablet, offId: off.id }], emulators });
  screen.getByRole("list", { name: "Devices" });
});

test("a start that is refused says why", async () => {
  const at = await startApp(["devices", "device-start"]);
  await openDeviceTab(at.user);
  const devices: Device[] = [{ ...pixel, id: "avd:Pixel_9", state: "off" }];
  await at.list({ tools: "ready", devices, emulators: { atOnce: 1, memory: 0 } });
  await at.user.click(screen.getByRole("button", { name: "Start Pixel 9" }));
  await act(async () => {
    at.fake.replyTo("devices.start", {
      outcome: "error",
      connection: 1,
      code: "failed",
      message: "This computer has too little free memory.",
    } as never);
    await flush();
  });
  expect(screen.getByRole("alert").textContent).toBe("This computer has too little free memory.");
});

test("a computer that cannot run emulators says what helps", async () => {
  const at = await startApp(["devices", "device-start"]);
  await openDeviceTab(at.user);
  const devices: Device[] = [{ ...pixel, id: "avd:Pixel_9", state: "off" }];
  const emulators = { atOnce: 1, memory: 0 };
  await at.list({ tools: "ready", devices, emulators: { ...emulators, problem: "kvm-closed" } });
  screen.getByText("This computer cannot run emulators yet");
  screen.getByText("sudo usermod -aG kvm $USER");
  expect(screen.queryByRole("button", { name: "Start Pixel 9" })).toBeNull();
  await at.changed({
    tools: "ready",
    devices: [],
    emulators: { ...emulators, problem: "kvm-missing" },
  });
  screen.getByText("This computer cannot run emulators");
  await at.changed({ tools: "ready", devices: [], emulators });
  screen.getByText("There is no emulator on this computer yet");
});

test("retrying after creation starts the same emulator", async () => {
  const at = await startApp(["devices", "device-use", "device-start", "device-make"]);
  await openDeviceTab(at.user);
  await at.list({
    tools: "ready",
    devices: [],
    emulators: { atOnce: 1, memory: 0, versions: ["17"] },
  });
  const press = async (name: string) => at.user.click(await screen.findByRole("button", { name }));
  await press("New emulator");
  await press("Create and start");
  const device = "avd:New";
  await act(async () => {
    at.fake.replyTo("devices.create", result({ device }));
    await flush();
    at.fake.replyTo("devices.start", {
      outcome: "error",
      connection: 1,
      code: "failed",
      message: "Too little memory.",
    } as never);
    await flush();
  });
  screen.getByText("Too little memory.");
  screen.getByText("Emulator created.");
  await press("Start again");
  expect(at.requests("devices.create")).toHaveLength(0);
  expect(at.requests("devices.start").map((call) => call.params)).toEqual([{ device }]);
});

async function failSettingsWrite(hasId: boolean) {
  const at = await startApp(["devices", "device-use", "device-start", "device-make"]);
  await openDeviceTab(at.user);
  const emulators = { atOnce: 2, memory: 0, versions: ["17", "16"] };
  const settings = { size: "tablet", version: "16" } as const;
  const offId = "avd:Whaleshark_1234abcd";
  const running = {
    ...tablet,
    id: "emulator-5560:Whaleshark_1234abcd",
    ...(hasId && { offId }),
    settings,
  };
  await at.list({ tools: "ready", devices: [running, pixel], emulators });
  const press = async (name: string) => at.user.click(await screen.findByRole("button", { name }));
  await press("Settings of Pixel Tablet");
  await press("4 GB");
  await press("Save");
  await at.changed({
    tools: "ready",
    devices: [{ ...tablet, id: offId, settings, state: "off" }],
    emulators,
  });
  await act(async () => {
    at.fake.replyTo("devices.change", {
      outcome: "error",
      connection: 1,
      code: "failed",
      message: "Disk full.",
    } as never);
    await flush();
  });
  screen.getByText("Disk full.");
  return { at, press, offId, settings, emulators };
}

test("an outside save after a failed write closes the dialog", async () => {
  const { at, offId, settings, emulators } = await failSettingsWrite(true);
  await at.changed({
    tools: "ready",
    devices: [{ ...tablet, id: offId, settings: { ...settings, memory: 4 }, state: "off" }],
    emulators,
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each([true, false])(
  "a failed change keeps the edits after the emulator stops with stopped id %s",
  async (hasId) => {
    const { at, press, offId, settings } = await failSettingsWrite(hasId);
    await press("Save");
    expect(at.requests("devices.change")[0]?.params).toEqual({
      device: offId,
      expected: settings,
      settings: { ...settings, memory: 4 },
    });
  },
);

async function failRestartAfterSaving(isStopping = false) {
  chooseDevice({ machine: "local", id: "local/s1" }, pixel.id);
  const at = await startApp([
    "devices",
    "device-use",
    "device-start",
    "device-make",
    "device-phones",
  ]);
  await openDeviceTab(at.user);
  const emulators = { atOnce: 1, memory: 0, versions: ["17"] };
  const settings = { size: "tablet", version: "17" } as const;
  const offId = "avd:Whaleshark_1234abcd";
  const used = { ...phone, use: { session: "s1" } };
  const running = { ...tablet, offId, settings };
  await at.list({ tools: "ready", devices: [running, used], emulators });
  const press = async (name: string) => at.user.click(await screen.findByRole("button", { name }));
  await press("Settings of Pixel Tablet");
  await press("6 GB");
  if (isStopping)
    await at.changed({
      tools: "ready",
      devices: [{ ...running, state: "off", isStopping: true }, used],
      emulators,
    });
  await press("Save");
  await act(async () => {
    await at.changed({
      tools: "ready",
      devices: [{ ...tablet, id: offId, settings: { ...settings, memory: 6 }, state: "off" }, used],
      emulators,
    });
    at.fake.replyTo("devices.change", {
      outcome: "error",
      connection: 1,
      code: "failed",
      message: "Too little memory.",
    } as never);
    await flush();
  });
  screen.getByText("Too little memory.");
  screen.getByText("Settings saved.");
  return { at, press, offId, settings, emulators };
}

test("restoring the original settings after saving closes the dialog", async () => {
  const { at, offId, settings, emulators } = await failRestartAfterSaving();
  await at.changed({
    tools: "ready",
    devices: [{ ...tablet, id: offId, settings, state: "off" }],
    emulators,
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each([false, true])(
  "retry only starts the emulator when saving with isStopping %s",
  async (isStopping) => {
    const { at, press, offId } = await failRestartAfterSaving(isStopping);
    await press("Start again");
    expect(at.requests("devices.change")).toHaveLength(0);
    expect(at.requests("devices.start").map((call) => call.params)).toEqual([{ device: offId }]);
  },
);

test("an emulator of our own is made, changed and deleted from the list", async () => {
  const at = await startApp(["devices", "device-use", "device-start", "device-make"]);
  await openDeviceTab(at.user);
  const emulators = { atOnce: 1, memory: 32 * 1024 ** 3, versions: ["17", "16"] };
  const show = (...devices: Device[]) => at.changed({ tools: "ready", devices, emulators });
  const press = (name: string) => at.user.click(screen.getByRole("button", { name }));
  const last = (method: string) => at.requests(method).at(-1)?.params;
  const answer = (method: "devices.create" | "devices.start" | "devices.change", device: string) =>
    act(async () => {
      at.fake.replyTo(method, result({ device }));
      await flush();
    });
  await at.list({ tools: "ready", devices: [], emulators });
  await press("New emulator");
  await screen.findByRole("dialog", { name: "New emulator" });
  await press("Tablet");
  await press("16");
  await press("4 GB");
  await press("Create and start");
  const settings = { size: "tablet", version: "16", memory: 4 } as const;
  expect(last("devices.create")).toEqual({ settings });
  await answer("devices.create", "avd:Own");
  expect(last("devices.start")).toEqual({ device: "avd:Own" });
  await answer("devices.start", tablet.id);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  const own: Device = { ...tablet, name: "Tablet", state: "starting", settings };
  await show(own, { ...pixel, id: "avd:Pixel_9", state: "off" });
  expect(screen.queryByRole("button", { name: "Settings of Pixel 9" })).toBeNull();
  await press("Settings of Tablet");
  await screen.findByRole("dialog", { name: "Tablet" });
  await press("Automatic");
  await show({ ...own, settings: { ...settings, version: "17" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await show(own);
  await press("Settings of Tablet");
  await screen.findByRole("dialog", { name: "Tablet" });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  await press("Automatic");
  screen.getByText("Tablet starts again with the new settings.");
  expect(screen.queryByText(/With another Android/)).toBeNull();
  await press("17");
  screen.getByText(/With another Android it starts empty/);
  await press("Save");
  expect(last("devices.change")).toEqual({
    expected: settings,
    device: tablet.id,
    settings: { size: "tablet", version: "17" },
  });
  await answer("devices.change", tablet.id);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await show({ ...own, state: "off", id: "avd:Own" });
  await press("Settings of Tablet");
  await screen.findByRole("dialog", { name: "Tablet" });
  await press("Delete");
  screen.getByText("Delete Tablet with the apps and data on it?");
  await show({ ...own, state: "off", id: "avd:Another" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await show({ ...own, state: "off", id: "avd:Own" });
  await press("Settings of Tablet");
  await screen.findByRole("dialog", { name: "Tablet" });
  await press("Delete");
  expect(at.requests("devices.delete")).toEqual([]);
  await press("Delete");
  expect(last("devices.delete")).toEqual({ device: "avd:Own" });
  await act(async () => {
    at.fake.replyTo("devices.delete", {
      outcome: "error",
      connection: 1,
      code: "failed",
      message: "This emulator is not there any more.",
    } as never);
    await flush();
  });
  expect(screen.getByRole("alert").textContent).toBe("This emulator is not there any more.");
  await press("Keep");
  await press("Cancel");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a phone is paired by its code, and by its address when it is not found", async () => {
  const at = await startApp(["devices", "device-phones", "device-pair"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [] });
  const open = async () => {
    await at.user.click(screen.getByRole("button", { name: "Connect a phone" }));
    await screen.findByRole("dialog", { name: "Connect a phone" });
  };
  const last = (method: string) => at.requests(method).at(-1)?.params;
  const answer = (method: "devices.pair" | "devices.connect", value: object) =>
    act(async () => {
      at.fake.replyTo(method, result(value));
      await flush();
    });
  const type = async (code: string) => {
    await at.user.click(screen.getByRole("textbox", { name: "Code" }));
    await at.user.keyboard(code);
  };
  const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await open();
  await type("04821");
  expect(at.requests("devices.pair")).toEqual([]);
  await at.user.keyboard("3");
  expect(last("devices.pair")).toEqual({ code: "048213" });
  screen.getByText("Looking for the phone…");
  await answer("devices.pair", { state: "connected" });
  await closed();

  await open();
  await type("048213");
  await answer("devices.pair", { state: "not-found" });
  const address = screen.getByRole("textbox", { name: /^The phone was not found/ });
  await at.user.type(address, "192.168.0.7");
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  expect(button("Pair").disabled).toBe(true);
  await at.user.type(address, ":37123{Enter}");
  expect(last("devices.pair")).toEqual({ code: "048213", address: "192.168.0.7:37123" });
  await act(async () => {
    at.fake.replyTo("devices.pair", {
      outcome: "error",
      connection: 1,
      code: "failed",
      message: "The phone did not take this code.",
    } as never);
    await flush();
  });
  expect(screen.getByRole("alert").textContent).toBe("The phone did not take this code.");
  await type("112233");
  expect(at.requests("devices.pair")).toEqual([]);
  await at.user.click(button("Pair"));
  await answer("devices.pair", { state: "paired" });
  await at.user.type(screen.getByRole("textbox", { name: /^Paired/ }), "192.168.0.7:41235{Enter}");
  expect(last("devices.connect")).toEqual({ address: "192.168.0.7:41235" });
  await answer("devices.connect", {});
  await closed();
});

test("real phones are listed with their connection, and shown only when somebody chose one", async () => {
  const at = await startApp(["devices", "device-use", "device-phones"]);
  await openDeviceTab(at.user);
  const closed: Device = { ...phone, id: "phone-2", name: "Phone", state: "unauthorized" };
  delete closed.version;
  const kept: Device = { ...closed, id: "phone-3", state: "offline", problem: "usb-rules" };
  await at.list({ tools: "ready", devices: [phone, { ...closed, connection: "cable" }, kept] });
  screen.getByText("Linux needs the USB rules for Android");
  screen.getByText("Android 17 over Wi-Fi");
  screen.getByText("Say yes on the phone to “Allow USB debugging?”");
  await at.user.click(screen.getByRole("button", { name: "Connect a phone" }));
  const dialog = await screen.findByRole("dialog", { name: "Connect a phone" });
  within(dialog).getByText(/Plug it into this computer/);
  expect(within(dialog).queryByRole("textbox")).toBeNull();
  await at.user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(at.requests("devices.attach")).toEqual([]);
  await at.user.click(screen.getByRole("button", { name: /^Pixel 6/ }));
  expect((await at.attached()).device).toBe(phone.id);
  await at.changed({ tools: "ready", devices: [phone, pixel] });
  await at.changed({ tools: "ready", devices: [pixel] });
  expect(at.requests("devices.attach")).toEqual([]);
  screen.getByRole("button", { name: "Pixel 9" });
  await at.changed({ tools: "ready", devices: [phone, pixel] });
  expect((await at.attached()).device).toBe(phone.id);
});

test("the phone that the agent of the session uses is shown, and says when it sleeps", async () => {
  const at = await startApp(["devices", "device-use", "device-phones"]);
  await openDeviceTab(at.user);
  const used: Device = { ...phone, use: { session: "s1", act: "tap" } };
  await at.list({ tools: "ready", devices: [used] });
  const { device, transfer } = await at.attached();
  expect(device).toBe(phone.id);
  const image = { isFull: true, isImage: true, time: 1, bytes: new Uint8Array(20).fill(7) };
  await at.frames(transfer, encodeDeviceSize(1080, 2400), ...encodeDevicePicture(image, 100));
  expect(screen.queryByText("The screen is off")).toBeNull();
  await at.changed({ tools: "ready", devices: [{ ...used, isAsleep: true }] });
  screen.getByText("The screen is off");
});

test("the tools menu opens the session desktop in one press and its own window starts wide", async () => {
  const second = secondWindow();
  const at = await startApp(["devices", "agent-desktops", "desktop-control"]);
  await at.user.click(screen.getByRole("button", { name: "Tools pane" }));
  await at.list({
    tools: "missing",
    devices: [
      {
        kind: "desktop",
        name: "Work",
        id: "desktop/1",
        session: "s1",
        platform: "linux",
        state: "ready",
      },
      pixel,
    ],
  });
  await at.user.click(await screen.findByRole("button", { name: /Device · Linux desktop/ }));
  expect((await at.attached()).device).toBe("desktop/1");
  vi.spyOn(window.screen, "availWidth", "get").mockReturnValue(1920);
  await at.user.click(screen.getByRole("button", { name: "Open in a window of its own" }));
  await second.inside.findByRole("img", { name: "Screen of Work" });
  const { transfer } = await at.attached();
  const image = { isFull: true, isImage: true, time: 1, bytes: new Uint8Array(8) };
  await at.frames(transfer, encodeDeviceSize(1080, 2400), ...encodeDevicePicture(image, 99));
  const clipboard = { readText: vi.fn(async () => "paste here"), writeText: vi.fn() };
  Object.defineProperty(second.own.navigator, "clipboard", {
    value: clipboard,
    configurable: true,
  });
  const click = (name: string) => at.user.click(second.inside.getByRole("button", { name }));
  const answer = async (value: object) =>
    act(async () => {
      at.fake.replyTo("devices.control", result(value));
      await flush();
    });
  await click("Take over");
  await answer({});
  await click("Paste text on desktop");
  expect(clipboard.readText).toHaveBeenCalledOnce();
  await click("Copy text from desktop clipboard");
  await answer({ text: "from Linux" });
  expect(clipboard.writeText).toHaveBeenCalledWith("from Linux");
  const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
  const field = second.inside.getByRole("textbox", { name: /F8/ });
  fireEvent.keyDown(field, { key: "k", ctrlKey: true });
  expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  fireEvent.keyDown(field, { key: "F8" });
  handledShortcut(second.page.activeElement!, "k", { ctrlKey: true });
  expect(focus).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  fireEvent.keyDown(second.page.activeElement!, { key: "k", ctrlKey: true });
  await screen.findByRole("dialog", { name: "Command palette" });
  expect(focus).toHaveBeenCalled();
  await at.user.keyboard("{Escape}");
  await click("Give back");
  expect(second.open.mock.calls[0]?.[2]).toContain("width=1280");
  await at.user.click(second.inside.getByRole("button", { name: /Show all devices/ }));
  expect(second.open).toHaveBeenCalledOnce();
  await at.user.click(second.inside.getByRole("button", { name: "Stop Work" }));
  expect(at.requests("devices.stop")[0]?.params).toEqual({ device: "desktop/1" });
  await at.user.click(screen.getByRole("button", { name: /^Linux desktop/ }));
  expect(second.close).toHaveBeenCalledOnce();
  await screen.findByRole("img", { name: "Screen of Work" });
});

test("the conversation and floating Android screen route keys through independent live transfers", async () => {
  vi.stubGlobal("VideoDecoder", QuickDecoder);
  vi.stubGlobal("EncodedVideoChunk", class {});
  const at = await movedOut();
  const first = await at.attached();
  await at.frames(first.transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  await openDeviceTab(at.user);
  await at.changed({
    tools: "ready",
    devices: [pixel, tablet],
    emulators: { atOnce: 2, memory: 32 * 1024 ** 3 },
  });
  screen.getByRole("button", { name: "Show it here" });
  screen.getByRole("button", { name: "Stop Pixel 9" });
  await at.user.click(screen.getByRole("button", { name: "Pixel Tablet" }));
  const second = await at.attached();
  expect(second.device).toBe(tablet.id);
  expect(first.transfer).not.toBe(second.transfer);
  await at.frames(second.transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  await at.user.click(at.inside.getByRole("button", { name: "Recents" }));
  await at.user.click(screen.getByRole("button", { name: "Home" }));
  const here = screen.getByRole("textbox", { name: "Type on Pixel Tablet" });
  const there = at.inside.getByRole("textbox", { name: "Type on Pixel 9" });
  there.focus();
  fireEvent.input(there, { target: { value: "a" } });
  here.focus();
  fireEvent.input(here, { target: { value: "b" } });
  const inputs = () =>
    at.fake.sendData.mock.calls.flatMap(([transfer, data]) =>
      decodeDeviceInput(data) ? [[transfer, decodeDeviceInput(data)]] : [],
    );
  expect(inputs()).toEqual([
    [first.transfer, { type: "key", key: "recents" }],
    [second.transfer, { type: "key", key: "home" }],
    [first.transfer, { type: "text", text: "a" }],
    [second.transfer, { type: "text", text: "b" }],
  ]);
  await act(async () => at.own.dispatchEvent(new Event("pagehide")));
  await at.user.click(screen.getByRole("button", { name: "Recents" }));
  expect(inputs().at(-1)).toEqual([second.transfer, { type: "key", key: "recents" }]);
  expect(at.requests("devices.stop")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Test conditions" })).toBeNull();
});
test("returning the marked device from the list selects it and leaves its emulator running", async () => {
  const at = await movedOut();
  await openDeviceTab(at.user);
  await at.user.click(screen.getByRole("button", { name: "Show it here" }));
  expect(at.close).toHaveBeenCalledOnce();
  screen.getByRole("img", { name: "Screen of Pixel 9" });
  expect(at.requests("devices.stop")).toHaveLength(0);
});
test("test conditions keep the confirmed custom reading through a refusal and discard unfinished edits", async () => {
  vi.stubGlobal("VideoDecoder", QuickDecoder);
  vi.stubGlobal("EncodedVideoChunk", class {});
  const at = await startApp(["devices", "device-input", "device-test-controls"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { transfer } = await at.attached();
  await at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  await at.user.click(screen.getByRole("button", { name: "Test conditions" }));
  expect(at.requests("devices.conditions")[0]?.params).toEqual({ transfer });
  const values = { available: ["fontScale", "location"], fontScale: 1.23, app: "org.example.demo" };
  await act(async () => at.fake.replyTo("devices.conditions", result(values)));
  await screen.findByText(/org.example.demo/);
  expect(screen.queryByRole("button", { name: "Fold" })).toBeNull();
  await at.user.click(screen.getByRole("button", { name: "150%" }));
  expect(at.requests("devices.setCondition")[0]?.params).toEqual({
    transfer,
    change: { kind: "fontScale", value: 1.5 },
  });
  await act(async () =>
    at.fake.replyTo("devices.setCondition", {
      outcome: "error",
      connection: 1,
      code: "failed",
      message: "Scale refused",
    } as never),
  );
  await screen.findByText("Scale refused");
  screen.getByText("Text size · 123%");
  await at.user.click(screen.getByRole("button", { name: "150%" }));
  await act(async () =>
    at.fake.replyTo("devices.setCondition", result({ ...values, fontScale: 1.5 })),
  );
  await screen.findByText("Text size · 150%");
  await at.user.type(screen.getByRole("textbox", { name: "Latitude" }), "20");
  await at.user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Test conditions" })).toBeNull());
  expect(at.requests("devices.setCondition")).toHaveLength(0);
});

test("a paused screen ignores a late change and reads its settings again when it resumes", async () => {
  vi.stubGlobal("VideoDecoder", QuickDecoder);
  vi.stubGlobal("EncodedVideoChunk", class {});
  const at = await startApp(["devices", "device-input", "device-test-controls"]);
  await openDeviceTab(at.user);
  await at.list({ tools: "ready", devices: [pixel] });
  const { transfer } = await at.attached();
  const draw = () => at.frames(transfer, encodeDeviceSize(576, 1280), ...videoFrames);
  await draw();
  await at.user.click(screen.getByRole("button", { name: "Test conditions" }));
  const reading = (fontScale: number) => result({ available: ["fontScale"], fontScale });
  await act(async () => at.fake.replyTo("devices.conditions", reading(1)));
  const large = screen.getByRole<HTMLButtonElement>("button", { name: "150%" });
  await at.user.click(large);
  await at.frames(transfer, encodeDevicePause());
  await act(async () => at.fake.replyTo("devices.setCondition", reading(1.5)));
  screen.getByText("Text size · 100%");
  expect(large.disabled).toBe(true);
  await draw();
  await act(async () => at.fake.replyTo("devices.conditions", reading(1.3)));
  screen.getByText("Text size · 130%");
  expect(large.disabled).toBe(false);
});
