import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Device } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { AgentDevices } from "./agent-devices.ts";
import { Devices } from "./devices.ts";
import type { ScreenItem } from "./platform.ts";
import { FakePlatform, item, phone, pixel, roomy } from "./test-platform.ts";

function setup(...devices: Device[]) {
  const platform = new FakePlatform();
  if (devices.length) platform.devices = devices;
  const folder = mkdtempSync(join(tmpdir(), "ws-agent-devices-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const clock = new TestClock();
  const all = new Devices({
    platform,
    clock,
    log: () => {},
    isWorking: () => true,
    ...roomy(),
  });
  onTestFinished(() => all.stop());
  const agent = new AgentDevices({
    devices: all,
    clock,
    folder: async () => folder,
    computer: () => "office",
  });
  const approve = vi.fn(async (_device: Device, _item?: ScreenItem) => false);
  const check = vi.fn();
  const call = { session: "one", signal: new AbortController().signal, approve, check };
  const last = () => platform.done.at(-1)?.action;
  return { clock, platform, all, agent, call, folder, approve, check, last };
}

describe("an agent finds its device", () => {
  const second = { ...pixel, id: "emulator-5556", name: "Small phone" };

  test("by itself when one runs, and by its id when several do", async () => {
    const one = setup();
    expect((await one.agent.read(one.call)).device.id).toBe(pixel.id);
    const two = setup(pixel, second);
    await expect(two.agent.read(two.call)).rejects.toThrow("Several devices run");
    const named = await two.agent.read({ ...two.call, device: second.id });
    expect(named.device).toEqual(second);
    await expect(two.agent.read({ ...two.call, device: "none" })).rejects.toThrow("No device has");
  });

  test("and goes on with the one that it acts on", async () => {
    const { agent, call, platform } = setup(pixel, second);
    await agent.act({ ...call, device: second.id }, { type: "key", key: "home" });
    await agent.act(call, { type: "key", key: "back" });
    expect(platform.done.map(({ device }) => device)).toEqual([second.id, second.id]);
  });

  test("and a real phone only by its id", async () => {
    const both = setup(pixel, phone);
    expect((await both.agent.read(both.call)).device.id).toBe(pixel.id);
    const { agent, call } = setup(phone);
    await expect(agent.read(call)).rejects.toThrow("Only a real phone of the person is ready");
    await agent.act({ ...call, device: phone.id }, { type: "key", key: "home" });
    expect((await agent.read(call)).device.id).toBe(phone.id);
    const closed = setup({ ...phone, state: "unauthorized" });
    await expect(closed.agent.read({ ...closed.call, device: phone.id })).rejects.toThrow(
      "Ask the person to say yes on the phone",
    );
  });

  test("and hears why there is none", async () => {
    const starting = setup({ ...pixel, state: "starting" });
    await expect(starting.agent.read(starting.call)).rejects.toThrow("No device is ready");
    const named = starting.agent.read({ ...starting.call, device: pixel.id });
    await expect(named).rejects.toThrow("Pixel 9 is not ready yet");
  });
});

describe("what an agent does", () => {
  test("goes to the middle of an item, or to a place", async () => {
    const { platform, agent, call, last } = setup();
    platform.items = [item(0, "text", "Shopping"), item(1, "button", "Add")];
    await agent.read(call);
    await agent.act(call, { type: "tap", ref: 2 });
    expect(last()).toEqual({ type: "tap", x: 0.5, y: expect.closeTo(0.15) });
    await agent.act(call, { type: "hold", at: { x: 0.2, y: 0.3 } });
    expect(last()).toEqual({ type: "hold", x: 0.2, y: 0.3 });
    await expect(agent.act(call, { type: "tap" })).rejects.toThrow("Give a ref, or x and y");
    await expect(agent.act(call, { type: "tap", ref: 9 })).rejects.toThrow("No item has that ref");
  });

  test("finds an item that moved, and refuses one that went away", async () => {
    const { platform, agent, call, last } = setup();
    platform.items = [
      item(0, "field", "Name"),
      item(5, "button", "Save"),
      item(6, "button", "Save"),
    ];
    await agent.read(call);
    await agent.act(call, { type: "text", ref: 1, text: "Oat milk", replaces: false });
    platform.items = [
      item(0, "field", "Name"),
      item(2, "button", "Save"),
      item(3, "button", "Save"),
    ];
    await agent.act(call, { type: "tap", ref: 3 });
    expect(last()).toEqual({ type: "tap", x: 0.5, y: expect.closeTo(0.35) });
    platform.items = [item(0, "field", "Name")];
    await expect(agent.act(call, { type: "tap", ref: 3 })).rejects.toThrow("The screen changed");
  });

  test("types into a field, and taps it first when it does not have the focus", async () => {
    const { platform, agent, call, last } = setup();
    platform.items = [item(0, "field", "Name"), item(1, "field", "Amount", "focused")];
    await agent.read(call);
    const text = { type: "text", text: "2", replaces: true } as const;
    await agent.act(call, { ...text, ref: 1 });
    expect(last()).toEqual({ ...text, at: { x: 0.5, y: 0.05 } });
    await agent.act(call, { ...text, ref: 2 });
    expect(last()).toEqual({ ...text, at: undefined });
  });

  test("swipes over the screen, over an item, or from one place to another", async () => {
    const { platform, agent, call, last } = setup();
    platform.items = [item(5, "list", "", "scrolls")];
    await agent.read(call);
    await agent.act(call, { type: "swipe", direction: "up" });
    const near = (value: number): unknown => expect.closeTo(value);
    expect(last()).toEqual({
      type: "swipe",
      from: { x: 0.5, y: near(0.74) },
      to: { x: 0.5, y: near(0.26) },
    });
    await agent.act(call, { type: "swipe", ref: 1, direction: "left" });
    expect(last()).toEqual({
      type: "swipe",
      from: { x: 0.8, y: near(0.55) },
      to: { x: near(0.2), y: near(0.55) },
    });
    await agent.act(call, { type: "swipe", at: { x: 0, y: 0.5 }, to: { x: 1, y: 0.5 } });
    expect(last()).toEqual({ type: "swipe", from: { x: 0, y: 0.5 }, to: { x: 1, y: 0.5 } });
    await expect(agent.act(call, { type: "swipe" })).rejects.toThrow("Give a direction");
  });

  test("asks the person first, and does nothing when they refuse", async () => {
    const { platform, agent, call, approve, check } = setup();
    approve.mockRejectedValueOnce(new Error("No"));
    await expect(agent.act(call, { type: "rotate" })).rejects.toThrow("No");
    check.mockImplementationOnce(() => {
      throw new Error("The mode changed");
    });
    await expect(agent.act(call, { type: "rotate" })).rejects.toThrow("The mode changed");
    expect(platform.done).toEqual([]);
    expect(approve).toHaveBeenLastCalledWith(pixel, undefined);
  });
});

test("disconnecting the device ends a wait for the person without acting", async () => {
  const { clock, platform, all, agent, call } = setup();
  all.uses.touched(pixel.id);
  const waiting = agent.act(call, { type: "key", key: "home" });
  await new Promise((resolve) => setImmediate(resolve));
  clock.advance(1_000);
  expect(all.uses.of(pixel.id)?.person).toBeDefined();
  platform.devices = [];
  platform.tell();
  clock.advance(60_000);
  await expect(waiting).rejects.toThrow("not there any more");
  expect(platform.done).toEqual([]);
});

test("a screen reference expires when another emulator takes the same id", async () => {
  const { platform, all, agent, call } = setup();
  const watching = all.follow();
  onTestFinished(watching.stop);
  platform.items = [item(0, "button", "Add")];
  await agent.read(call);
  platform.devices = [];
  platform.tell();
  platform.devices = [{ ...pixel, name: "Small phone" }];
  platform.items = [item(0, "button", "Delete")];
  platform.tell();
  await expect(agent.act(call, { type: "tap", ref: 1 })).rejects.toThrow("not there any more");
  expect(platform.done).toEqual([]);
});

test("a screen reference expires when the emulator changes between watches", async () => {
  const { platform, agent, call } = setup({ ...pixel, mark: "first" });
  platform.items = [item(0, "button", "Add")];
  await agent.read(call);
  expect(platform.watchers).toBe(0);
  platform.devices = [{ ...pixel, mark: "second" }];
  platform.items = [item(0, "button", "Delete")];
  await expect(agent.act(call, { type: "tap", ref: 1 })).rejects.toThrow("not there any more");
  expect(platform.done).toEqual([]);
});

test("a screen reference expires when a listed phone goes offline and comes back", async () => {
  const ready = { ...phone, mark: "same" };
  const { platform, all, agent, call } = setup(ready);
  const named = { ...call, device: phone.id };
  const watching = all.follow();
  onTestFinished(watching.stop);
  platform.items = [item(0, "button", "Add")];
  await agent.read(named);
  platform.devices = [{ ...ready, state: "offline" }];
  platform.tell();
  platform.devices = [ready];
  platform.items = [item(0, "button", "Delete")];
  platform.tell();
  await expect(agent.act(named, { type: "tap", ref: 1 })).rejects.toThrow("not there any more");
  expect(platform.done).toEqual([]);
});

test("approval does not transfer to another device with the same id", async () => {
  const { platform, agent, call, approve } = setup();
  approve.mockImplementationOnce(async () => {
    platform.devices = [];
    platform.tell();
    platform.devices = [pixel];
    platform.tell();
    return true;
  });
  await expect(agent.act(call, { type: "key", key: "home" })).rejects.toThrow("not there any more");
  expect(platform.done).toEqual([]);
});

test("a touch while the agent checks an approved button prevents the tap", async () => {
  const { platform, all, agent, call, approve } = setup();
  platform.items = [item(0, "button", "Add")];
  await agent.read(call);
  approve.mockResolvedValueOnce(true);
  const read = platform.read.bind(platform);
  vi.spyOn(platform, "read").mockImplementationOnce(async () => {
    const screen = await read();
    all.uses.touched(pixel.id);
    return screen;
  });
  await expect(agent.act(call, { type: "tap", ref: 1 })).rejects.toThrow("The person used");
  expect(platform.done).toEqual([]);
});

test("a touch of the person makes the refs of the agent old", async () => {
  const { platform, all, agent, call } = setup();
  platform.items = [item(0, "button", "Add")];
  await agent.read(call);
  all.uses.touched(pixel.id);
  all.uses.giveBack(pixel.id);
  await expect(agent.act(call, { type: "tap", ref: 1 })).rejects.toThrow("The person used");
  expect(await agent.act(call, { type: "key", key: "back" })).toEqual({ wasTouched: true });
  await agent.read(call);
  expect(await agent.act(call, { type: "tap", ref: 1 })).toEqual({ wasTouched: false });
});

test.each([{ app: "com.example.other" }, { link: "https://example.com" }])(
  "a build leaves the device list only after %j opens successfully",
  async (target) => {
    const { all, agent, call, clock, folder, platform } = setup();
    const file = join(folder, "app.apk");
    writeFileSync(file, "apk");
    const app = "com.example.pantry";
    await all.opens.open({ id: "build-1", session: call.session, app, size: 3, file });
    const build = async () => (await all.list()).devices[0]!.build;
    await expect.poll(build).toMatchObject({ id: "build-1", state: "open" });
    clock.advance(30_000);

    await agent.open(call, { app, isFresh: true });
    expect(await build()).toMatchObject({ id: "build-1", state: "open" });
    vi.spyOn(platform, "open").mockRejectedValueOnce(new Error("Cannot open"));
    await expect(agent.open(call, { ...target, isFresh: false })).rejects.toThrow("Cannot open");
    expect(await build()).toMatchObject({ id: "build-1", state: "open" });

    await agent.open(call, { ...target, isFresh: false });
    expect(await build()).toBeUndefined();
  },
);

test("an app is installed from a file in the session's folder, and only an app", async () => {
  const { platform, agent, call, folder, approve } = setup();
  const app = Buffer.from("PK\x03\x04 an app");
  writeFileSync(join(folder, "app.apk"), app);
  writeFileSync(join(folder, "notes.txt"), "Notes");
  expect(await agent.install(call, "app.apk")).toMatchObject({ file: "app.apk" });
  expect(platform.installed).toEqual([app]);
  await expect(agent.install(call, "notes.txt")).rejects.toThrow("Give an .apk file");
  await expect(agent.install(call, "none.apk")).rejects.toThrow("There is no such file");
  await expect(agent.install(call, ".")).rejects.toThrow("Give an .apk file");
  expect(approve).toHaveBeenCalledOnce();
});

test.skipIf(process.platform === "win32")("a named pipe is refused at once", async () => {
  const { agent, call, folder } = setup();
  execFileSync("mkfifo", [join(folder, "app.apk")]);
  await expect(agent.install(call, "app.apk")).rejects.toThrow("Give an .apk file");
});

test("the devices are followed only while the agent works with one", async () => {
  const { platform, agent, call } = setup();
  await agent.picture(call);
  await agent.act(call, { type: "rotate" });
  expect(platform.watchers).toBe(0);
});

test("an agent cannot restart Android support after the person turns it off", async () => {
  const { all, agent, call, platform } = setup();
  await all.setHelpers(false);
  await expect(agent.list()).rejects.toThrow("off");
  await expect(agent.read(call)).rejects.toThrow("off");
  await expect(agent.start(call)).rejects.toThrow("off");
  expect(platform.watchers).toBe(0);
  await all.setHelpers(true);
  expect(await agent.list()).toMatchObject({ devices: [pixel] });
});
