import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeDataFrame, encodeDeviceInput, type Device } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { FakePlatform, item, pixel, tablet } from "../devices/test-platform.ts";
import { previewJson } from "../given-secrets.ts";
import { deviceTools } from "./device-tools.ts";
import { tick } from "./test-secrets.ts";
import { setup as setupSessions } from "./test-session-tools.ts";

type Setup = Parameters<typeof setupSessions>[0];

async function setup(options: Setup = {}, devices = new FakePlatform()) {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-device-tools-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const s = setupSessions({ mode: "full-access", devices, dataDir, ...options });
  s.sessions.send({ session: s.caller, text: "Test the app" });
  await tick();
  const pass = async (seconds: number) => {
    for (let second = 0; second < seconds; second++) {
      s.clock.advance(1_000);
      await tick();
    }
  };
  const transfer = 7;
  const attach = async () => {
    s.peer.request(1, "devices.attach", { device: pixel.id, transfer, quality: "high" });
    await tick();
    devices.videos.at(-1)!.sink.size({ width: 576, height: 1280 });
    await tick();
  };
  const touch = () =>
    s.peer.connection.receive(
      encodeDataFrame(transfer, encodeDeviceInput({ type: "key", key: "home" })),
    );
  return { ...s, dataDir, devices, pass, attach, touch };
}

/** On a computer that has an emulator which is off, beside those that run. */
async function setupEmulators(options: Setup = {}, ...running: Device[]) {
  const platform = new FakePlatform();
  const emulators = platform.addEmulators(...running);
  return { ...(await setup(options, platform)), emulators };
}

const tap = { action: "tap", x: 0.5, y: 0.5 };

describe("the devices tools", () => {
  test("list what runs, and who uses it", async () => {
    const { result } = await setup();
    const shown = {
      id: pixel.id,
      kind: "emulator",
      name: "Pixel 9",
      android: "17",
      state: "ready",
    };
    expect(await result("device_list", {})).toEqual({ devices: [shown] });
    await result("device_act", tap);
    expect(await result("device_list", {})).toEqual({ devices: [{ ...shown, used_by: "you" }] });
  });

  test("read the screen in short lines, in parts when it is long", async () => {
    const { devices, result } = await setup();
    devices.items = [item(0, "field", "Name", "focused"), item(1, "button", 'Add "milk"')];
    expect(await result("device_read", {})).toEqual({
      device: pixel.id,
      app: "com.example.app",
      items: ['1 field "Name" focused 0.50,0.05', '2 button "Add \\"milk\\"" 0.50,0.15'],
      next: null,
    });
    devices.items = Array.from({ length: 300 }, (_, row) =>
      item(row % 10, "text", `Row ${row} 🐋`),
    );
    type Part = { items: string[]; next: number | null };
    const first = await result<Part>("device_read", {});
    const second = await result<Part>("device_read", { from: first.next });
    expect(first.items.length + second.items.length).toBeLessThanOrEqual(300);
    expect(second.items[0]).toMatch(new RegExp(`^${first.next! + 1} text "Row ${first.next} `));
  });

  test("give a small JPEG as the picture", async () => {
    const { call } = await setup();
    const answer = await call("device_screenshot", {});
    if (!("picture" in answer)) throw new Error("No picture");
    expect(Buffer.from(answer.picture!, "base64").subarray(0, 3).toString("hex")).toBe("ffd8ff");
    expect(JSON.parse(answer.text)).toEqual({
      device: pixel.id,
      width: 32,
      height: 64,
      screenshot: expect.stringMatching(/^shot-/),
    });
  });

  test("show a screenshot to the person by its id, in the session that took it only", async () => {
    const { result, call, caller, start, dataDir, sessions } = await setup();
    const answer = await call("device_screenshot", {});
    if (!("picture" in answer)) throw new Error("No picture");
    const { screenshot } = JSON.parse(answer.text) as { screenshot: string };
    const about = { title: "The empty list", recommend: "Take it." };
    const shown = { ...about, before: screenshot, after: screenshot };
    expect(await call("show_proof", shown)).toEqual({ text: "Shown." });
    const [proof] = readdirSync(join(dataDir, "proofs", caller));
    const picture = Buffer.from(answer.picture!, "base64");
    expect((await sessions.proofs.picture(caller, proof!, "before"))?.bytes).toEqual(picture);
    const refused = { error: `not_found: There is no screenshot ${screenshot} any more.` };
    expect(await call("show_proof", { ...about, picture: screenshot }, start())).toEqual(refused);
    expect(await result("device_screenshot", {})).not.toMatchObject({ screenshot });
  });

  test("keep the newest lines of a long log", async () => {
    const { devices, result } = await setup();
    devices.logged = Array.from({ length: 400 }, (_, line) => `W/App: line ${line}`).join("\n");
    const { lines, left_out } = await result<{ lines: string[]; left_out: number }>("device_log", {
      lines: 400,
      app: "com.example.app",
      problems: true,
    });
    expect(lines.at(-1)).toBe("W/App: line 399");
    expect(lines.length + left_out).toBe(400);
    expect(left_out).toBeLessThan(150);
    expect(devices.wishes).toEqual([{ lines: 400, app: "com.example.app", hasOnlyProblems: true }]);
  });

  test("do each action, and refuse one that is not whole", async () => {
    const { devices, call, result } = await setup();
    await result("device_act", { action: "long_press", x: 0, y: 1 });
    await result("device_act", { action: "swipe", x: 0, y: 1, to_x: 1, to_y: 0 });
    await result("device_act", { action: "type", text: "", replace: true });
    await result("device_act", { action: "key", key: "back" });
    expect(await result("device_act", { action: "rotate" })).toEqual({ done: "rotate" });
    expect(devices.done.map(({ action }) => action)).toEqual([
      { type: "hold", x: 0, y: 1 },
      { type: "swipe", from: { x: 0, y: 1 }, to: { x: 1, y: 0 } },
      { type: "text", text: "", replaces: true, at: undefined },
      { type: "key", key: "back" },
      { type: "rotate" },
    ]);
    for (const [input, problem] of [
      [{ action: "tap" }, "failed: Give a ref, or x and y."],
      [{ action: "type" }, "failed: Give the text to type."],
      [{ action: "key" }, "failed: Give the key to press."],
      [{ ...tap, device: "none" }, "failed: No device has that id. See device_list."],
    ] as const)
      expect(await call("device_act", input)).toMatchObject({ error: problem });
  });

  test("open an app or a link", async () => {
    const { devices, result } = await setup();
    expect(await result("device_open", { app: "com.example.app", fresh: true })).toEqual({
      device: pixel.id,
      opened: true,
    });
    expect(devices.opened).toEqual([{ app: "com.example.app", link: undefined, isFresh: true }]);
  });

  test("say when the device does not answer, without its words", async () => {
    const { devices, call, logs } = await setup();
    devices.read = () => Promise.reject(new Error("balance 1,234"));
    expect(await call("device_read", {})).toMatchObject({
      error: "failed: The device did not answer device_read. See device_list.",
    });
    expect(logs.join("\n")).not.toContain("1,234");
  });
});

describe("an action of an agent", () => {
  test("waits for the person, and ends after a minute with a plain answer", async () => {
    const { devices, call, attach, touch, pass } = await setup();
    await attach();
    await call("device_act", tap);
    touch();
    const waiting = call("device_act", tap);
    for (let part = 0; part < 6; part++) {
      await pass(10);
      touch();
    }
    await pass(1);
    expect(await waiting).toMatchObject({
      error:
        "session_busy: The person uses the device now, so nothing was done. Looking still works. Try again later.",
    });
    expect(devices.done).toHaveLength(1);
  });

  test("waits for the agent of another session, and names it", async () => {
    const { call, caller, sessions, start, pass } = await setup();
    sessions.rename({ session: caller, title: "Shopping list" });
    await call("device_act", tap);
    const other = start();
    sessions.send({ session: other, text: "go" });
    await tick();
    const waiting = call("device_act", tap, other);
    await pass(61);
    expect(await waiting).toMatchObject({
      error:
        "session_busy: The agent of the session “Shopping list” uses the device now, so nothing was done. Try again later.",
    });
  });

  test.each(["ask", "accept-edits"] as const)("asks the person in the mode %s", async (mode) => {
    const { devices, call, sessions, caller, data } = await setup({ mode });
    devices.items = [item(0, "button", "Delete all")];
    await call("device_read", {});
    const answer = async (choice: string) => {
      const waiting = call("device_act", { action: "tap", ref: 1 });
      await tick();
      const { request } = data(caller);
      expect(sessions.fetch({ session: caller }).items.at(-1)).toMatchObject({
        details: {
          title: "Allow this action on Pixel 9?",
          subject: {
            name: "device_act",
            input: previewJson({ action: "tap", item: "button Delete all" }),
          },
        },
      });
      sessions.answer({
        session: caller,
        request: request!.id,
        answer: { kind: "approval", choice },
      });
      return waiting;
    };
    expect(await answer("deny")).toMatchObject({ error: expect.stringMatching(/^not_allowed: /) });
    expect(devices.done).toEqual([]);
    expect(await answer("allow")).toEqual({ text: '{"done":"tap"}' });
    expect(devices.done).toHaveLength(1);
  });

  /** Begins a tap in the mode `ask`. `question` is what the person reads. */
  async function asked(s: Awaited<ReturnType<typeof setup>>, input: object) {
    const waiting = s.call("device_act", { action: "tap", ...input });
    await tick();
    const item = s.sessions.fetch({ session: s.caller }).items.at(-1);
    const { request } = s.data(s.caller);
    const allow = () => {
      s.sessions.answer({
        session: s.caller,
        request: request!.id,
        answer: { kind: "approval", choice: "allow" },
      });
      return waiting;
    };
    return { question: JSON.stringify(item), allow };
  }

  test("taps what the person allowed, also when the agent read a new screen meanwhile", async () => {
    const s = await setup({ mode: "ask" });
    s.devices.items = [item(0, "button", "Cancel")];
    await s.call("device_read", {});
    const { question, allow } = await asked(s, { ref: 1 });
    expect(question).toContain("Cancel");
    s.devices.items = [item(0, "button", "Delete all"), item(1, "button", "Cancel")];
    await s.call("device_read", {});
    expect(await allow()).toEqual({ text: '{"done":"tap"}' });
    expect(s.devices.done.map(({ action }) => action)).toEqual([
      { type: "tap", x: 0.5, y: expect.closeTo(0.15) },
    ]);
  });

  test("does nothing when the screen changed by itself and shows the item no more", async () => {
    const s = await setup({ mode: "ask" });
    s.devices.items = [item(0, "button", "Cancel")];
    await s.call("device_read", {});
    const { allow } = await asked(s, { ref: 1 });
    s.devices.items = [item(0, "button", "Delete all")];
    expect(await allow()).toMatchObject({
      error: expect.stringMatching(/^failed: The screen changed/),
    });
    expect(s.devices.done).toEqual([]);
  });

  test("names the item of the device that it goes to", async () => {
    const s = await setup({ mode: "ask" });
    const tablet = { ...pixel, id: "emulator-5556", name: "Pixel Tablet" };
    s.devices.devices = [pixel, tablet];
    await (await asked(s, { device: tablet.id, x: 0.5, y: 0.5 })).allow();
    s.devices.items = [item(0, "button", "Save")];
    await s.call("device_read", { device: tablet.id });
    s.devices.items = [item(0, "button", "Delete all")];
    await s.call("device_read", { device: pixel.id });
    const { question, allow } = await asked(s, { ref: 1 });
    expect(question).toContain("Pixel Tablet");
    expect(question).toContain("Save");
    s.devices.items = [item(0, "button", "Save")];
    await allow();
    expect(s.devices.done.map(({ device }) => device)).toEqual([tablet.id, tablet.id]);
  });

  test("does not ask the person about a ref that is no item", async () => {
    const { call, sessions, caller } = await setup({ mode: "ask" });
    const before = sessions.fetch({ session: caller }).items.length;
    expect(await call("device_act", { action: "tap", ref: 3 })).toMatchObject({
      error: "failed: No item has that ref. Read the screen with device_read.",
    });
    expect(sessions.fetch({ session: caller }).items).toHaveLength(before);
  });

  test("needs a running turn, while looking does not", async () => {
    const { call, start } = await setup();
    const resting = start();
    expect(await call("device_act", tap, resting)).toMatchObject({
      error: "This tool works only during a turn, and no turn is running.",
    });
    expect(await call("device_list", {}, resting)).toHaveProperty("text");
  });
});

describe("an emulator that an agent needs", () => {
  test("starts, is the agent's until it stops, and is stopped by it", async () => {
    const { devices, call, result, emulators } = await setupEmulators();
    expect(await call("device_read", {})).toMatchObject({
      error: "failed: No device is ready. Start an emulator with device_start.",
    });
    expect(await call("device_read", { device: tablet.id })).toMatchObject({
      error: "failed: Tablet is off. Start it with device_start.",
    });
    const starting = result<{ device: string }>("device_start", {});
    await tick();
    const { id } = devices.devices[0]!;
    expect(await result("device_list", {})).toEqual({
      devices: [
        { id, kind: "emulator", name: "Tablet", android: "16", state: "starting", used_by: "you" },
      ],
    });
    emulators.boot(id);
    expect(await starting).toEqual({ device: id, name: "Tablet", state: "ready" });
    expect(await result("device_start", {})).toEqual(await starting);
    expect(await result("device_stop", {})).toEqual({ stopped: "Tablet" });
    expect(emulators.asked).toEqual([`start ${tablet.id}`, `stop ${id}`]);
  });

  test("waits a minute for room, and hears what for", async () => {
    const { call, start, sessions, caller, pass, emulators } = await setupEmulators({}, pixel);
    sessions.rename({ session: caller, title: "Shopping list" });
    await call("device_act", tap);
    const other = start();
    sessions.send({ session: other, text: "go" });
    await tick();
    const waiting = call("device_start", { device: tablet.id }, other);
    await pass(61);
    expect(await waiting).toMatchObject({
      error:
        "session_busy: Tablet was not started. Pixel 9 runs for the session “Shopping list”, and there is no room for both. Try again later, or use what runs.",
    });
    emulators.end(pixel.id);
    await pass(60);
    expect(emulators.asked).toEqual([]);
  });

  test("says when it does not come up", async () => {
    const { devices, call, emulators } = await setupEmulators();
    const starting = call("device_start", {});
    await tick();
    emulators.end(devices.devices[0]!.id);
    expect(await starting).toMatchObject({ error: "failed: Tablet did not start." });
  });

  test("tells its agent once that it crashed", async () => {
    const { devices, call, emulators } = await setupEmulators({}, pixel);
    await call("device_act", tap);
    emulators.crashed.add(pixel.id);
    devices.act = () => Promise.reject(new Error("gone"));
    const crashed = {
      error: expect.stringContaining("Pixel 9 stopped by itself. That is a fault"),
    };
    expect(await call("device_act", tap)).toMatchObject(crashed);
    emulators.end(pixel.id);
    expect(await call("device_act", tap)).toMatchObject({
      error: "failed: No device is ready. Start an emulator with device_start.",
    });
  });

  test("is left alone when the person started it", async () => {
    const { call } = await setupEmulators({}, pixel);
    expect(await call("device_stop", {})).toMatchObject({
      error: expect.stringContaining("only the person stops it"),
    });
  });

  test("starts only when the person allows it", async () => {
    const { call, sessions, caller, data, emulators } = await setupEmulators({ mode: "ask" });
    const waiting = call("device_start", {});
    await tick();
    expect(sessions.fetch({ session: caller }).items.at(-1)).toMatchObject({
      details: { title: "Start Tablet?" },
    });
    const { request } = data(caller);
    sessions.answer({
      session: caller,
      request: request!.id,
      answer: { kind: "approval", choice: "deny" },
    });
    expect(await waiting).toMatchObject({ error: expect.stringMatching(/^not_allowed: /) });
    expect(emulators.asked).toEqual([]);
  });

  test("cannot start on a computer that does not run any", async () => {
    const { call, emulators } = await setupEmulators();
    emulators.found = { problem: "kvm-closed" };
    expect(await call("device_start", {})).toMatchObject({
      error: expect.stringContaining("cannot run emulators yet"),
    });
  });
});

test("only looking goes without the person's word", () => {
  const rows = deviceTools.map(({ name, askFirst, asksPerson, needsTurn }) => ({
    name,
    asks: askFirst && !!asksPerson && needsTurn,
  }));
  expect(rows.filter(({ asks }) => asks).map(({ name }) => name)).toEqual([
    "device_start",
    "device_act",
    "device_install",
    "device_open",
    "device_stop",
  ]);
});
