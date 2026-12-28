import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "tailwindcss";
import { createRequire } from "node:module";
import {
  decodeDesktopInput,
  decodeDeviceAnswer,
  decodeDeviceInput,
  encodeDevicePicture,
  encodeDeviceSize,
  type Device,
} from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { showToolsTab } from "../shell";
import { getLayout } from "../layout";
import { handledShortcut } from "../test/keys";
import { resetToolTabs, setWindowSize } from "../test/app";
import { deferred } from "../test/agents";
import { openDeviceTab, pixel, startApp, tablet } from "../test/devices";
import { flush, result, onLocal, sessionEntity } from "../test/server";
import { chooseDevice, wholeList } from "./chosen";

const desktop: Device = {
  id: "desktop/run",
  name: "Title s1",
  kind: "desktop",
  platform: "linux",
  session: "s1",
  state: "ready",
};
const features = ["devices", "agent-desktops", "desktop-control", "desktop-paste"];
const button = (name: string | RegExp) => screen.getByRole("button", { name });
beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
  chooseDevice({ machine: "local", id: "local/s1" }, wholeList);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.stubGlobal("VideoDecoder", class {});
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1280, height: 800, close() {} }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("start uses the local session id and shows missing packages and a copyable command without Android", async () => {
  const at = await startApp(features);
  await openDeviceTab(at.user);
  await at.list({
    tools: "missing",
    devices: [{ ...desktop, session: "other" }],
    desktopSetup: { missing: ["openbox", "Xtigervnc"], command: "apt install openbox" },
  });
  screen.getByText(/openbox, Xtigervnc/);
  await at.user.click(button("Copy command"));
  expect(await navigator.clipboard.readText()).toBe("apt install openbox");
  expect(at.requests("devices.attach")).toHaveLength(0);
  await at.user.click(button("Start Linux desktop"));
  expect(at.requests("devices.start")[0]?.params).toEqual({ session: "s1" });
  await act(async () => {
    at.fake.replyTo("devices.start", result({ device: desktop.id }));
    await flush();
  });
  await at.changed({ tools: "failed", devices: [desktop, pixel] });
  expect((await at.attached()).device).toBe(desktop.id);
  await at.changed({ tools: "ready", devices: [pixel] });
  screen.getByText("The desktop stopped.");
  button("Start Linux desktop");
});

test("a desktop that only lacks video says what makes it smoother", async () => {
  const at = await startApp(features);
  await openDeviceTab(at.user);
  await at.list({
    tools: "missing",
    devices: [],
    desktopSetup: { missing: ["ffmpeg"], command: "apt install ffmpeg", forVideo: true },
  });
  screen.getByText("Install ffmpeg for a smoother picture.");
  button("Copy command");
});

test("a browser that decodes no video asks for images", async () => {
  vi.stubGlobal("VideoDecoder", undefined);
  const at = await startApp(features);
  await waitFor(() => expect(at.fake.waiting()).toContain("devices.list"));
  await at.list({ tools: "ready", devices: [desktop] });
  await at.user.click(button(/^Linux desktop/));
  expect((await at.attached()).quality).toBe("still");
});

test("a server without desktops keeps the old list", async () => {
  const at = await startApp();
  await openDeviceTab(at.user);
  await at.list({ tools: "missing", devices: [], desktopSetup: { missing: ["openbox"] } });
  expect(screen.queryByText(/desktop|openbox/i)).toBeNull();
});

async function watching(available = features) {
  const at = await startApp(available);
  await waitFor(() => expect(at.fake.waiting()).toContain("devices.list"));
  await at.list({ tools: "ready", devices: [desktop, pixel] });
  expect(at.requests("devices.attach")).toHaveLength(0);
  await at.user.click(button(/^Linux desktop/));
  const { device, quality, transfer } = await at.attached();
  expect([device, quality]).toEqual([desktop.id, "high"]);
  const frame = encodeDevicePicture(
    { isFull: true, isImage: true, time: 1, bytes: new Uint8Array(8) },
    99,
  );
  await at.frames(transfer, encodeDeviceSize(1280, 800), ...frame);
  const canvas = screen.getByRole<HTMLCanvasElement>("img", { name: "Screen of Title s1" });
  canvas.setPointerCapture = vi.fn();

  at.fake.sendData.mockClear();
  const answer = async (value: object) =>
    act(async () => {
      at.fake.replyTo("devices.control", result(value));
      await flush();
    });
  const take = async () => {
    await at.user.click(button("Take over"));

    expect(at.requests("devices.control")[0]?.params).toEqual({ transfer, action: "take" });
    await answer({});
    return screen.getByRole("textbox", { name: /F8/ });
  };
  const sent = () =>
    at.fake.sendData.mock.calls.map(
      ([, bytes]) => decodeDesktopInput(bytes) ?? decodeDeviceInput(bytes),
    );
  return { ...at, canvas, take, sent, answer, transfer, frame };
}

test("watch ignores input, takeover captures buttons, hover, wheel, shortcuts and composition until F8 or give back", async () => {
  const at = await watching();
  at.canvas.getBoundingClientRect = () => new DOMRect(10, 20, 640, 400);
  const point = { clientX: 330, clientY: 220, pointerId: 4 };
  fireEvent.pointerDown(at.canvas, { ...point, buttons: 1 });
  fireEvent.wheel(at.canvas, { ...point, deltaY: 100 });
  fireEvent.keyDown(at.canvas, { key: "x" });
  expect(at.sent()).toEqual([]);
  const field = await at.take();
  expect(document.activeElement).toBe(field);
  screen.getByText(/Agent actions wait.*The agent can still look/);
  fireEvent.pointerMove(at.canvas, point);
  for (const buttons of [1, 2, 4, 7, 0]) fireEvent.pointerDown(at.canvas, { ...point, buttons });
  fireEvent.wheel(at.canvas, { ...point, deltaX: -100, deltaY: 200 });
  expect(at.sent()).toMatchObject([
    ...[0, 1, 4, 2, 7, 0].map((buttons) => ({
      type: "pointer",
      buttons,
      x: expect.closeTo(0.5),
      y: expect.closeTo(0.5),
    })),
    { type: "scroll", right: -1, down: 2 },
  ]);
  at.fake.sendData.mockClear();
  fireEvent.keyDown(field, { key: "Control", code: "ControlLeft" });
  fireEvent.keyDown(field, { key: "k", code: "KeyK", ctrlKey: true });
  fireEvent.keyUp(field, { key: "k", code: "KeyK", ctrlKey: true });
  fireEvent.input(field, { target: { value: "日本語" }, isComposing: true });
  fireEvent.compositionEnd(field);
  fireEvent.keyDown(field, { key: "F8" });
  expect(document.activeElement).toBe(button("Give back"));
  expect(at.sent()).toEqual([
    { type: "keysym", keysym: 0xffe3, down: true },
    { type: "keysym", keysym: 107, down: true },
    { type: "keysym", keysym: 107, down: false },
    { type: "text", text: "日本語" },
    { type: "keysym", keysym: 0xffe3, down: false },
  ]);
  await at.user.keyboard("{Enter}");
  expect(at.requests("devices.giveBack")[0]?.params).toEqual({ device: desktop.id });
  fireEvent.pointerMove(at.canvas, point);
  expect(at.sent()).toHaveLength(5);
});

test("the server learns the size on the display, also on a new stream, and a smaller video keeps the size at 100%", async () => {
  const box = vi
    .spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 640, 360));
  const at = await startApp(features);
  await waitFor(() => expect(at.fake.waiting()).toContain("devices.list"));
  await at.list({ tools: "ready", devices: [desktop] });
  await at.user.click(button(/^Linux desktop/));
  const shown = () =>
    at.fake.sendData.mock.calls
      .map(([, bytes]) => decodeDeviceAnswer(bytes))
      .filter((answer) => answer?.type === "shown");
  expect(shown()).toEqual([]);
  const { transfer } = await at.attached();
  const size = { type: "shown", width: 640, height: 360 };
  expect(shown()).toEqual([size]);
  await at.frames(transfer, encodeDeviceSize(960, 540, { width: 1920, height: 1080 }));
  const canvas = screen.getByRole("img", { name: "Screen of Title s1" });
  await at.user.click(button("Show desktop at 100%"));
  expect(canvas.style.width).toBe("1920px");
  // A part without its picture, so the app starts again.
  await at.frames(transfer, Uint8Array.of(3, 1));
  await at.attached();
  await waitFor(() => expect(shown()).toEqual([size, size]));
  box.mockRestore();
});

test("only plain unhandled F8 leaves the desktop keyboard", async () => {
  const at = await watching();
  const field = await at.take();
  handledShortcut(field, "F8");
  handledShortcut(field, "Enter");
  expect(at.sent()).toEqual([]);
  fireEvent.keyDown(field, { key: "F8", shiftKey: true });
  fireEvent.keyUp(field, { key: "F8", shiftKey: true });
  expect(document.activeElement).toBe(field);
  expect(at.sent()).toEqual(
    [true, false].map((down) => ({ type: "keysym", keysym: 0xffc5, down })),
  );
});

test("clipboard text crosses only on request, hiding detaches and showing returns to watch", async () => {
  const at = await watching();
  const field = await at.take();
  const text = "one\ttwo\nthree";
  await navigator.clipboard.writeText(text);
  await at.user.click(button("Paste text on desktop"));
  await waitFor(() => expect(at.fake.waiting()).toContain("devices.control"));
  expect(at.requests("devices.control")[0]?.params).toEqual({
    transfer: at.transfer,
    action: "paste",
    text,
  });
  expect(screen.queryByText("Pasted on the desktop")).toBeNull();
  expect(document.activeElement === field).toBe(true);
  await at.user.keyboard("{Enter}");
  expect(at.sent()).toEqual(
    [true, false].map((down) => ({ type: "keysym", keysym: 0xff0d, down })),
  );
  expect(at.requests("devices.control")).toHaveLength(1);
  await at.answer({});
  await screen.findByText("Pasted on the desktop");
  await at.user.click(button("Copy text from desktop clipboard"));
  expect(at.requests("devices.control")[0]?.params).toEqual({
    transfer: at.transfer,
    action: "copy",
  });
  await at.answer({ text: "さようなら" });
  await screen.findByText("Copied from the desktop");
  expect(await navigator.clipboard.readText()).toBe("さようなら");
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  expect(at.requests("devices.detach")[0]?.params).toEqual({ transfer: at.transfer });
  visible.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  const next = await at.attached();
  await at.frames(next.transfer, encodeDeviceSize(1280, 800), ...at.frame);
  button("Take over");
  expect(screen.queryByRole("textbox", { name: /F8/ })).toBeNull();
});

test("without a lasting control lock the original desktop feature is watch only", async () => {
  const at = await watching(["devices", "agent-desktops"]);
  screen.getByText(/Watching · The agent has control/);
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  fireEvent.pointerDown(at.canvas, { buttons: 1 });
  expect(at.sent()).toEqual([]);
  expect(at.requests("devices.control")).toHaveLength(0);
});

test("a queued emulator keeps its selection when a session desktop is available", async () => {
  const at = await watching([...features, "device-start"]);
  await at.user.click(button(/Show all devices/));
  const off: Device = { ...tablet, id: "avd:Tablet", state: "off" };
  const show = (device: Device) =>
    at.changed({
      tools: "ready",
      devices: [desktop, pixel, device],
      emulators: { atOnce: 1, memory: 0 },
    });
  await show(off);
  await at.user.click(button("Start Pixel Tablet"));
  await act(async () => {
    at.fake.replyTo("devices.start", result({ device: off.id }));
    await flush();
  });
  await show({ ...off, waitsFor: pixel.id });
  await show({ ...tablet, offId: off.id });
  expect((await at.attached()).device).toBe(tablet.id);
  await at.user.click(button(/^Linux desktop/));
  expect((await at.attached()).device).toBe(desktop.id);
});

test("returning to the Linux desktop tab selects it even after choosing an emulator", async () => {
  const at = await watching();
  await at.user.click(button(/Show all devices/));
  await at.user.click(button("Pixel 9"));
  screen.getByRole("img", { name: "Screen of Pixel 9" });
  act(() => showToolsTab("files"));
  await at.user.click(screen.getByRole("tab", { name: /Device · Linux desktop/ }));
  await screen.findByRole("img", { name: "Screen of Title s1" });
});

function measure(canvas: HTMLCanvasElement) {
  const pane = canvas.parentElement!;
  const picture = canvas.getBoundingClientRect();
  const box = pane.getBoundingClientRect();
  pane.scrollTo(10000, 10000);
  return {
    width: picture.width,
    height: picture.height,
    paneWidth: box.width,
    paneHeight: box.height,
    available: pane.closest("section")!.getBoundingClientRect().bottom - box.top,
    left: picture.left - box.left,
    top: picture.top - box.top,
    scroll: [pane.scrollLeft, pane.scrollTop],
    overflow: [picture.width - pane.clientWidth, picture.height - pane.clientHeight],
  };
}

const chrome = process.env.CHROME_BIN ?? "google-chrome";
const hasChrome = spawnSync(chrome, ["--version"]).status === 0;
// Its first start on a computer is slow, and must not count towards the first of these tests.
beforeAll(() => {
  if (hasChrome) spawnSync(chrome, ["--headless", "--no-first-run", "--dump-dom", "about:blank"]);
});
test.runIf(hasChrome).each([
  [1920, 1080, 1],
  [2560, 1440, 1],
  [3840, 2160, 1],
  [1920, 1080, 2],
])(
  "at %i by %i with scale %i a native pixel is a display pixel and fit keeps the ratio",
  async (width, height, density) => {
    vi.stubGlobal("devicePixelRatio", density);
    const at = await watching();
    act(() => setWindowSize(width, height));
    const { toolsWidth } = getLayout().state;
    const display = at.canvas.closest("section, .\\@container")!;
    const fit = display.outerHTML;
    await at.user.click(button("Show desktop at 100%"));
    expect(screen.getByRole("region", { name: "Linux desktop" }).tabIndex).toBe(0);
    const native = display.outerHTML;
    await at.user.click(button("Fit desktop to pane"));
    const classes = [display, ...display.querySelectorAll("[class]")].flatMap((node) => [
      ...node.classList,
    ]);
    const tailwind = readFileSync(
      createRequire(import.meta.url).resolve("tailwindcss/index.css"),
      "utf8",
    );
    const css = (await compile(tailwind)).build(classes);

    const html = `<!doctype html><style>${css}
      section { display:flex; flex-direction:column; height:${height}px; width:${width}px }
      section:first-child {width:${toolsWidth}px}
      section#native {width:420px;height:360px}
      </style><section>${fit}</section><section>${display.outerHTML}</section><section id="native">${native}</section>
      <script>
      document.body.textContent = JSON.stringify(Array.from(document.querySelectorAll('canvas'), ${measure.toString()}));
      </script>`;
    const profile = mkdtempSync(join(tmpdir(), "desktop-layout-"));
    try {
      const output = execFileSync(
        chrome,
        [
          "--headless",
          "--disable-background-networking",
          "--no-first-run",
          "--user-data-dir=" + profile,
          "--force-device-scale-factor=" + density,
          "--dump-dom",
          "data:text/html;charset=utf-8," + encodeURIComponent(html),
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
      const boxes = JSON.parse(output.split("<body>")[1]!.split("</body>")[0]!) as ReturnType<
        typeof measure
      >[];
      expect(boxes).toHaveLength(3);
      boxes.forEach((box, i) => {
        expect(box.width / box.height).toBeCloseTo(1.6, 2);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.top).toBeGreaterThanOrEqual(0);
        if (i === 2) {
          expect([box.width * density, box.height * density]).toEqual([1280, 800]);
          expect([box.left, box.top]).toEqual([0, 0]);
          expect(box.scroll.every((offset) => offset > 0)).toBe(true);
          expect(box.scroll).toEqual(box.overflow);
        } else {
          expect(box.paneWidth).toBe(i === 0 ? toolsWidth : width);
          expect(box.available).toBeLessThan(height);
          expect(box.paneHeight).toBeCloseTo(Math.min(box.available, box.paneWidth / 1.6), 1);
          expect(box.width).toBeCloseTo(Math.min(box.paneWidth, box.paneHeight * 1.6), 1);
          expect(box.scroll).toEqual([0, 0]);
        }
      });
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);

const emptyMessage = () => screen.queryByText("Nothing is open on this desktop");

test("a desktop without windows says so, lets everything through and is quiet once one opens", async () => {
  const at = await watching();
  expect(emptyMessage()).toBeNull();
  const shows = (more: object) =>
    at.changed({ tools: "ready", devices: [{ ...desktop, ...more }, pixel] });
  await shows({ isEmpty: true });
  const status = emptyMessage()!.closest("[role=status]")!;
  within(status as HTMLElement).getByText("Ask the agent to open a program.");
  expect(status.classList).toContain("pointer-events-none");
  expect(screen.getByRole("region", { name: "Linux desktop" }).contains(status)).toBe(false);
  await at.user.click(button("Show desktop at 100%"));
  expect(emptyMessage()).not.toBeNull();
  await at.user.click(button("Fit desktop to pane"));
  const field = await at.take();
  expect(document.activeElement).toBe(field);
  expect(emptyMessage()).not.toBeNull();
  await at.user.keyboard("a");
  expect(at.sent()).toHaveLength(2);
  await shows({});
  expect(emptyMessage()).toBeNull();
  expect(status.isConnected).toBe(true);
  await shows({ isEmpty: true });
  expect(emptyMessage()).not.toBeNull();
  await at.user.click(button("Give back"));
  expect(emptyMessage()).not.toBeNull();
});

test("waiting and a failure win over the message of an empty desktop", async () => {
  const at = await startApp(features);
  await waitFor(() => expect(at.fake.waiting()).toContain("devices.list"));
  await at.list({ tools: "ready", devices: [{ ...desktop, isEmpty: true }] });
  await at.user.click(button(/^Linux desktop/));
  const { transfer } = await at.attached();
  screen.getByText("Waiting for the desktop…");
  expect(emptyMessage()).toBeNull();
  const picture = { isFull: true, isImage: true, time: 1, bytes: new Uint8Array(8) };
  await at.frames(transfer, encodeDeviceSize(1280, 800), ...encodeDevicePicture(picture, 99));
  expect(screen.queryByText("Waiting for the desktop…")).toBeNull();
  expect(emptyMessage()).not.toBeNull();
  await act(async () =>
    at.fake.emit({
      kind: "event",
      connection: 1,
      name: "devices.ended",
      data: { transfer, reason: "failed" },
    }),
  );
  button("Try again");
  expect(emptyMessage()).toBeNull();
});

test("sleep, a lost connection and a stopped screen explain how to continue", async () => {
  const at = await watching();
  await at.changed({ tools: "ready", devices: [{ ...desktop, isAsleep: true }] });
  screen.getByText(/Wake it to continue/);
  await at.changed({ tools: "ready", devices: [desktop] });
  const next = await at.attached();
  await act(async () =>
    at.fake.emit({
      kind: "event",
      connection: 1,
      name: "devices.ended",
      data: { transfer: next.transfer, reason: "failed" },
    }),
  );
  await at.user.click(button("Try again"));
  await at.attached();
  await act(async () => at.fake.setState({ state: "connecting", ...onLocal }));
  // The line beside the message box offers it too.
  const lost = await screen.findByText(/Connection lost.*wake it first/);
  await at.user.click(within(lost.parentElement!).getByRole("button", { name: "Reconnect" }));
  expect(at.fake.retry).toHaveBeenCalledOnce();
});

test("an archived session stops showing the desktop", async () => {
  const at = await watching();
  await act(async () => {
    at.fake.changed(1, "e", 3, 4, [sessionEntity("s1", 4, { archivedAt: 1 })]);
    await flush();
  });

  await waitFor(() => expect(at.requests("devices.detach")).toHaveLength(1));
  screen.getByText(/This session ended/);
  expect(screen.queryByRole("button", { name: "Start Linux desktop" })).toBeNull();
});

test("a refused takeover stays in watch and a clipboard failure leaves control available", async () => {
  const at = await watching();
  await at.user.click(button("Take over"));
  await act(async () => {
    at.fake.replyTo("devices.control", {
      outcome: "error",
      code: "conflict",
      message: "Another window controls this desktop.",
    });
    await flush();
  });
  screen.getByText("Another window controls this desktop.");
  expect(screen.queryByRole("textbox", { name: /F8/ })).toBeNull();
  const field = await at.take();
  vi.spyOn(navigator.clipboard, "readText").mockRejectedValue(new Error());
  await at.user.click(button("Paste text on desktop"));
  await screen.findByText(/Check clipboard permissions/);
  expect(document.activeElement === field).toBe(true);
  expect(at.sent()).toEqual([]);
  await at.user.click(button("Give back"));
});

test("side buttons stay pointer buttons, cancellation and blur release input, focus can return after F8", async () => {
  const at = await watching();
  const field = await at.take();
  fireEvent.pointerDown(at.canvas, { buttons: 8, pointerId: 1 });
  fireEvent.pointerMove(at.canvas, { buttons: 25, pointerId: 1 });
  fireEvent.pointerMove(at.canvas, { buttons: 16, pointerId: 1 });
  fireEvent.pointerCancel(at.canvas, { pointerId: 1 });
  expect(at.sent()).toMatchObject([8, 25, 16, 0].map((buttons) => ({ type: "pointer", buttons })));
  fireEvent.keyDown(field, { key: "F8" });
  await at.user.click(button("Focus desktop keyboard"));
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: "ж", code: "KeyZ" });
  fireEvent.keyDown(field, { key: "Tab" });
  fireEvent.blur(field);
  expect(at.sent().filter((input) => input?.type === "keysym")).toEqual(
    [true, false].flatMap((down) =>
      [0x1000436, 0xff09].map((keysym) => ({ type: "keysym", keysym, down })),
    ),
  );
});

test("reconnecting to a broken stream drops control and ignores a late frame from the previous size", async () => {
  const at = await watching();
  await at.take();
  await act(async () => at.fake.frame({ kind: "invalid" }));
  expect(at.requests("devices.attach")).toHaveLength(1);
  const next = await at.attached();
  const late = deferred<ImageBitmap>();
  vi.stubGlobal(
    "createImageBitmap",
    vi
      .fn()
      .mockReturnValueOnce(late.promise)
      .mockResolvedValue({ width: 800, height: 600, close() {} }),
  );
  await at.frames(next.transfer, encodeDeviceSize(1280, 800), ...at.frame);
  await at.frames(next.transfer, encodeDeviceSize(800, 600), ...at.frame);
  await act(async () => {
    late.resolve({ width: 1280, height: 800, close() {} });
    await flush();
  });
  expect(at.canvas.width).toBe(800);
  button("Take over");
});

test("a repeated key whose modifier changed releases the old symbol first", async () => {
  const at = await watching();
  const field = await at.take();
  fireEvent.keyDown(field, { key: "A", code: "KeyA", shiftKey: true });
  fireEvent.keyDown(field, { key: "a", code: "KeyA", repeat: true });
  fireEvent.keyUp(field, { key: "a", code: "KeyA" });
  expect(at.sent()).toEqual(
    [65, 97].flatMap((keysym) => [true, false].map((down) => ({ type: "keysym", keysym, down }))),
  );
});

test("a paste into the desktop keyboard reports a refused paste", async () => {
  const at = await watching();
  await at.take();
  await at.user.paste("plain");
  expect(at.sent()).toEqual([]);
  await waitFor(() => expect(at.fake.waiting()).toContain("devices.control"));
  expect(at.requests("devices.control")[0]?.params).toEqual({
    transfer: at.transfer,
    action: "paste",
    text: "plain",
  });
  await act(async () => {
    at.fake.replyTo("devices.control", {
      outcome: "error",
      code: "failed",
      message: "Could not paste on the desktop.",
    });
    await flush();
  });
  screen.getByText("Could not paste on the desktop.");
});

test("an older server never gets a multiline paste as keystrokes", async () => {
  const at = await watching(["devices", "agent-desktops", "desktop-control"]);
  await at.take();
  await navigator.clipboard.writeText("one\ntwo");
  await at.user.click(button("Paste text on desktop"));
  expect(at.sent()).toEqual([]);
  await screen.findByText("Update the server to paste on the desktop.");
});

test.each([
  ["Control", "ctrlKey", 0xffe3],
  ["Meta", "metaKey", 0xffeb],
] as const)(
  "the browser handles %s+V after the desktop releases the modifier",
  async (key, flag, keysym) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(key === "Meta" ? "MacIntel" : "Linux");
    const at = await watching();
    const field = await at.take();
    fireEvent.keyDown(field, { key, [flag]: true });
    expect(fireEvent.keyDown(field, { key: "v", code: "KeyV", [flag]: true })).toBe(true);
    expect(at.sent()).toEqual([true, false].map((down) => ({ type: "keysym", keysym, down })));
    await at.user.paste("local");
    fireEvent.keyUp(field, { key: "v", code: "KeyV" });
    fireEvent.keyUp(field, { key });
    expect(at.sent()).toHaveLength(2);
    expect(at.requests("devices.control").map((r) => r.params)).toEqual([
      { transfer: at.transfer, action: "paste", text: "local" },
    ]);
    await at.answer({});
  },
);

test("Control held through paste applies to the next shortcut", async () => {
  const at = await watching();
  const field = await at.take();
  const ctrl = { key: "Control", code: "ControlRight", location: 2 };
  fireEvent.keyDown(field, { ...ctrl, ctrlKey: true });
  fireEvent.keyDown(field, { key: "v", code: "KeyV", ctrlKey: true });
  await at.user.paste("local");
  fireEvent.keyUp(field, { key: "v", code: "KeyV", ctrlKey: true });
  fireEvent.keyDown(field, { key: "z", code: "KeyZ", ctrlKey: true });
  fireEvent.keyUp(field, { key: "z", code: "KeyZ", ctrlKey: true });
  fireEvent.keyUp(field, ctrl);
  expect(at.sent()).toEqual([
    { type: "keysym", keysym: 0xffe4, down: true },
    { type: "keysym", keysym: 0xffe4, down: false },
    { type: "keysym", keysym: 0xffe4, down: true },
    { type: "keysym", keysym: 122, down: true },
    { type: "keysym", keysym: 122, down: false },
    { type: "keysym", keysym: 0xffe4, down: false },
  ]);
  await at.answer({});
});

test("a non-Latin paste shortcut reaches the browser", async () => {
  const at = await watching();
  const field = await at.take();
  expect(fireEvent.keyDown(field, { key: "м", code: "KeyV", ctrlKey: true })).toBe(true);
  expect(at.sent()).toEqual([]);
});

test("Enter during a pending clipboard read follows the paste request", async () => {
  const at = await watching();
  await at.take();
  const read = deferred<string>();
  const clipboard = vi.spyOn(navigator.clipboard, "readText").mockReturnValue(read.promise);
  await at.user.click(button("Paste text on desktop"));
  await at.user.keyboard("{Enter}");
  expect(clipboard).toHaveBeenCalledOnce();
  expect(at.sent()).toEqual([]);
  const beforeInput: unknown[] = [];
  at.fake.sendData.mockImplementationOnce(() => {
    beforeInput.push(...at.requests("devices.control").map((request) => request.params));
  });
  await act(async () => read.resolve("local"));
  expect(beforeInput).toEqual([{ transfer: at.transfer, action: "paste", text: "local" }]);
  expect(at.sent()).toEqual(
    [true, false].map((down) => ({ type: "keysym", keysym: 0xff0d, down })),
  );
  await at.answer({});
});

test.each(["pointer", "scroll"])("Control applies to %s after paste", async (type) => {
  const at = await watching();
  const field = await at.take();
  fireEvent.keyDown(field, { key: "Control", ctrlKey: true });
  fireEvent.keyDown(field, { key: "v", code: "KeyV", ctrlKey: true });
  await at.user.paste("local");
  fireEvent.keyUp(field, { key: "v", code: "KeyV", ctrlKey: true });
  at.fake.sendData.mockClear();
  at.canvas.getBoundingClientRect = () => new DOMRect(0, 0, 640, 400);
  if (type === "pointer")
    fireEvent.pointerDown(at.canvas, { buttons: 1, pointerId: 1, ctrlKey: true });
  else fireEvent.wheel(at.canvas, { deltaY: 100, ctrlKey: true });
  fireEvent.keyUp(field, { key: "Control" });
  expect(at.sent()).toMatchObject([
    { type: "keysym", keysym: 0xffe3, down: true },
    { type },
    { type: "keysym", keysym: 0xffe3, down: false },
  ]);
  await at.answer({});
});

test("Ctrl+V remains a remote shortcut on Mac", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const at = await watching();
  const field = await at.take();
  fireEvent.keyDown(field, { key: "Control", ctrlKey: true });
  expect(fireEvent.keyDown(field, { key: "v", code: "KeyV", ctrlKey: true })).toBe(false);
  fireEvent.keyUp(field, { key: "v", code: "KeyV", ctrlKey: true });
  fireEvent.keyUp(field, { key: "Control" });
  expect(at.sent()).toEqual([
    { type: "keysym", keysym: 0xffe3, down: true },
    { type: "keysym", keysym: 118, down: true },
    { type: "keysym", keysym: 118, down: false },
    { type: "keysym", keysym: 0xffe3, down: false },
  ]);
});

test("a second paste focuses the desktop before the first read finishes", async () => {
  const at = await watching();
  const field = await at.take();
  const read = deferred<string>();
  const clipboard = vi
    .spyOn(navigator.clipboard, "readText")
    .mockResolvedValue("second")
    .mockReturnValueOnce(read.promise);
  await at.user.click(button("Paste text on desktop"));
  await at.user.click(button("Paste text on desktop"));
  expect(document.activeElement === field).toBe(true);
  await at.user.keyboard("{Enter}");
  await act(async () => read.resolve("first"));
  expect(clipboard).toHaveBeenCalledTimes(2);
  expect(at.sent()).toEqual(
    [true, false].map((down) => ({ type: "keysym", keysym: 0xff0d, down })),
  );
  await at.answer({});
  await at.answer({});
});
