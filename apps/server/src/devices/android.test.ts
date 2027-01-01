import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Device, DevicePicture, DeviceSetup } from "@whaleshark/protocol";
import type { DownloadSource } from "../dictation/download-source.ts";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { until } from "../terminals/test-terminals.ts";
import { systemSessionClock } from "../timeline.ts";
import { readExactly } from "./adb.ts";
import { Android } from "./android.ts";
import { adbPortOf, findAdb, findEmulator } from "./android-tools.ts";
import type { FoundEmulators, PlatformTools } from "./platform.ts";
import { turnCommand } from "./scrcpy.ts";
import { askClipboard } from "./scrcpy-control.ts";
import { FakeAdb, type FakeDevice } from "./test-adb.ts";
import { startGoogle } from "./test-catalogue.ts";
import { ForgottenNotes } from "./test-platform.ts";
import { codec, packet, session } from "./test-video.ts";

let folder: string;
let fake: FakeAdb;
let port: number;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "ws-android-"));
  fake = new FakeAdb();
  port = await fake.listen();
});
afterEach(async () => {
  await fake.close();
  rmSync(folder, { recursive: true });
});

function android(
  env: Record<string, string> = {},
  logs: string[] = [],
  source?: DownloadSource,
  withVideo = true,
) {
  const videoProgram = join(folder, "scrcpy-server");
  writeFileSync(videoProgram, "the program");
  return new Android({
    environment: async () => ({ ANDROID_ADB_SERVER_PORT: String(port), PATH: "", ...env }),
    home: folder,
    clock: systemSessionClock,
    log: (line) => logs.push(line),
    ...(withVideo && { videoProgram }),
    notes: new ForgottenNotes(),
    ownAvds: join(folder, "emulators"),
    ownTools: join(folder, "tools"),
    ...(source && { source }),
    computer: { problem: async () => undefined, isSlow: false, freeDisk: async () => Infinity },
  });
}

const emulator = (details: string, more: Partial<FakeDevice> = {}): FakeDevice => ({
  serial: "emulator-5554",
  state: "device",
  shell: (command) => (command.startsWith("getprop") ? details : undefined),
  ...more,
});

function watching(platform: Android) {
  const told: {
    tools: PlatformTools;
    devices: readonly Device[];
    emulators?: FoundEmulators;
    setup?: DeviceSetup;
  }[] = [];
  const stop = platform.watch((tools, devices, emulators, setup) =>
    told.push({ tools, devices, ...(emulators && { emulators }), ...(setup && { setup }) }),
  );
  return { told, stop };
}

describe("the Android devices of a computer", () => {
  test("identifies a replacement on the same port after adb restarts", async () => {
    fake.set(emulator("First\n17\n1\n"));
    const { told, stop } = watching(android());
    try {
      await until(() => told.length > 0, "first list");
      await fake.close();
      fake = new FakeAdb();
      fake.set(emulator("Second\n16\n1\n"));
      await fake.listen(port);
      await until(
        () => told.slice(1).some((list) => list.devices[0]?.state === "ready"),
        "next ready emulator",
      );
      expect(told.at(-1)?.devices[0]?.name).toBe("Second");
    } finally {
      stop();
    }
  });

  test("ignores identification still in flight from the last tracker", async () => {
    let pending: Socket | undefined;
    fake.set(
      emulator("", {
        feed: (_, socket) => {
          pending = socket;
          return true;
        },
      }),
    );
    const { told, stop } = watching(android());
    try {
      await until(() => !!pending, "first question");
      fake.disconnectTrackers();
      await until(() => fake.trackers === 0, "disconnect");
      fake.set(emulator("Second\n16\n1\n"));
      await until(() => fake.trackers === 1, "new tracker");
      pending?.end("First\n17\n1\n");
      await until(() => told.some((list) => list.devices[0]?.state === "ready"), "ready emulator");
      expect(told.at(-1)?.devices[0]?.name).toBe("Second");
    } finally {
      stop();
    }
  });

  test("lists running emulators by name", async () => {
    fake.set(emulator("Pixel_9\n17\n1\n"));
    const { told, stop } = watching(android());
    await until(() => told.length > 0, "the first list");
    const pixel = { id: "emulator-5554", name: "Pixel 9", kind: "emulator", platform: "android" };
    expect(told).toHaveLength(1);
    expect(told).toMatchObject([
      { tools: "ready", devices: [{ ...pixel, version: "17", state: "ready" }] },
    ]);
    fake.set(emulator("Pixel_9\n17\n1\n", { state: "offline" }));
    await until(() => told.length > 1, "the second list");
    expect(told[1]!.devices).toEqual([{ ...pixel, version: "17", state: "starting" }]);
    fake.set();
    await until(() => told.length > 2, "the third list");
    expect(told[2]).toMatchObject({ tools: "ready", devices: [] });
    stop();
    await until(() => fake.openSockets === 0, "every connection to end");
  });

  test("says that an emulator starts until its system is up", async () => {
    let details = "Pixel_9\n17\n\n";
    fake.set({ ...emulator(""), shell: () => details });
    const { told, stop } = watching(android());
    await until(() => told.length > 0, "the first list");
    expect(told[0]!.devices[0]!.state).toBe("starting");
    details = "Pixel_9\n17\n1\n";
    await until(() => told.at(-1)!.devices[0]!.state === "ready", "the emulator to be up");
    stop();
  });

  test("starts adb's server when there is one, and else says that it is missing", async () => {
    await fake.close();
    const without = watching(android());
    await until(() => without.told.length > 0, "the first list");
    expect(without.told).toMatchObject([{ tools: "missing", devices: [] }]);
    without.stop();

    const tools = join(folder, "Android", "Sdk", "platform-tools");
    mkdirSync(tools, { recursive: true });
    writeFileSync(join(tools, "adb"), `#!/bin/sh\necho "$@" > "${folder}/started"\nexit 1\n`);
    chmodSync(join(tools, "adb"), 0o755);
    expect(await findAdb({}, folder)).toBe(join(tools, "adb"));
    const logs: string[] = [];
    const broken = android({}, logs);
    for (let i = 0; i < 2; i++) {
      const failing = watching(broken);
      await until(() => failing.told.length > 0, "the first list");
      expect(failing.told).toMatchObject([{ tools: "failed", devices: [] }]);
      failing.stop();
    }
    expect(logs).toEqual(["Could not follow Android devices: adb's server did not start"]);
    fake = new FakeAdb();
    await fake.listen();
  });

  test.runIf(process.platform === "linux" && process.arch === "x64")(
    "installs what emulators need, and makes the first one with it",
    async () => {
      const google = await startGoogle();
      const platform = android({}, [], google.source);
      const { told, stop } = watching(platform);
      await until(() => told.length > 0, "the first list");
      expect(told[0]).toMatchObject({ tools: "ready", setup: { for: "emulators" } });
      expect(told[0]!.emulators).toBeUndefined();
      const { offer } = await platform.setup.offer();
      await platform.setup.install(offer);
      await until(() => told.at(-1)!.devices.length > 0, "the first emulator");
      await until(() => told.at(-1)!.setup === undefined, "the end of the installation");
      expect(told.at(-1)).toMatchObject({
        devices: [{ name: "Phone", version: "17", state: "off", settings: { size: "phone" } }],
        emulators: { versions: ["17"], hasMoreVersions: true },
      });
      const older = await platform.setup.offer("15");
      await platform.setup.install(older.offer, { size: "tablet", version: "15" });
      await until(() => told.at(-1)!.devices.length > 1, "the emulator with the other Android");
      expect(told.at(-1)).toMatchObject({
        devices: [{ name: "Phone" }, { name: "Tablet", version: "15", state: "off" }],
        emulators: { versions: ["17", "15"] },
      });
      const sdk = join(folder, "tools", "sdk");
      expect(await findEmulator({}, folder, sdk)).toBe(join(sdk, "emulator", "emulator"));
      expect(existsSync(join(sdk, "platform-tools"))).toBe(false);
      const own = join(folder, "emulators");
      const systems = readdirSync(own)
        .filter((name) => name.endsWith(".avd"))
        .map((name) => readFileSync(join(own, name, "config.ini"), "utf8"))
        .map((config) => /^image\.sysdir\.1=(.*)$/m.exec(config)?.[1]);
      expect(new Set(systems)).toEqual(
        new Set([
          `${sdk}/system-images/android-35/google_apis/x86_64/`,
          `${sdk}/system-images/android-37.2/google_apis/x86_64/`,
        ]),
      );
      expect(existsSync(join(folder, "Android"))).toBe(false);
      stop();
      await google.close();
    },
  );

  test("the tools of the person come before those of this server", async () => {
    const own = join(folder, "tools", "sdk");
    const person = join(folder, "Android", "Sdk");
    const elsewhere = join(folder, "bin");
    const place = (path: string) => {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "", { mode: 0o755 });
      return path;
    };
    const find = () => findAdb({ PATH: elsewhere }, folder, own);
    expect(await find()).toBeUndefined();
    for (const path of [
      join(own, "platform-tools", "adb"),
      join(elsewhere, "adb"),
      join(person, "platform-tools", "adb"),
    ])
      expect([place(path), await find()]).toEqual([path, path]);
  });

  test("uses the port of the person's own adb", () => {
    expect(adbPortOf({})).toBe(5037);
    expect(adbPortOf({ ANDROID_ADB_SERVER_PORT: "5138" })).toBe(5138);
    expect(adbPortOf({ ANDROID_ADB_SERVER_PORT: "no" })).toBe(5037);
  });

  test("shows the screen as video, asks for a new full picture, and leaves nothing behind", async () => {
    const sockets: Socket[] = [];
    const names = new Set<string>();
    const written: Buffer[] = [];
    const open = (name: string, socket: Socket) => {
      names.add(name);
      sockets.push(socket);
      socket.on("data", (bytes: Buffer) => written.push(bytes));
      if (sockets.length > 1) return;
      socket.write(Buffer.concat([codec, session(576, 1280)]));
      socket.write(packet({ full: true, micros: 1_000n }, [7]));
    };
    const shell = (command: string) => {
      if (command.startsWith("getprop")) return "Pixel_9\n17\n1\n";
      return command.includes("user_rotation") ? "" : undefined;
    };
    fake.set(emulator("", { open, shell }));
    const platform = android();
    const { told, stop } = watching(platform);
    await until(() => told.length > 0, "the first list");

    const seen: unknown[] = [];
    const video = platform.video!("emulator-5554", "low", {
      size: (size) => seen.push(size),
      picture: ({ time }: DevicePicture) => seen.push(time),
      ended: (problem) => seen.push(problem),
    });
    await until(() => sockets.length === 2 && seen.length === 2, "the first picture");
    expect(seen).toEqual([{ width: 576, height: 1280 }, 1]);
    const run = /^scrcpy_([0-9a-f]{8})$/.exec([...names].join())![1]!;
    expect(fake.pushed).toEqual([
      { path: `/data/local/tmp/whaleshark-${run}.jar,33188`, bytes: Buffer.from("the program") },
    ]);
    expect(fake.commands.at(-1)).toContain(`scid=${run} `);
    expect(fake.commands.at(-1)).toContain("max_size=1024 video_bit_rate=1000000 max_fps=30");
    await until(() => {
      video.renew();
      return written.length > 0;
    }, "the request for a full picture");
    expect(written[0]![0]).toBe(17);
    video.act!({ type: "key", key: "home" });
    await until(() => Buffer.concat(written).includes(Buffer.of(0, 0, 0, 0, 0, 3)), "the key");
    video.act!({ type: "rotate" });
    await until(() => fake.commands.at(-1)!.includes("user_rotation"), "the turn");

    video.stop();
    stop();
    await until(() => fake.openSockets === 0, "every connection to end");
    expect(seen).toHaveLength(2);
  });

  test("ends a video when its control socket closes", async () => {
    const sockets: Socket[] = [];
    fake.set(emulator("", { open: (_, socket) => sockets.push(socket) }));
    const platform = android();
    const { told, stop } = watching(platform);
    await until(() => told.length > 0, "the first list");
    let ended = false;
    platform.video!("emulator-5554", "low", {
      size: () => {},
      picture: () => {},
      ended: () => {
        ended = true;
      },
    });
    await until(() => sockets.length === 2, "both sockets");
    sockets[1]!.end();
    await until(() => ended, "the video to end with its control socket");
    stop();
    await until(() => fake.openSockets === 0, "every connection to end");
  });

  test.each(["absent", "removed"])(
    "leaves the field alone when the paste program is %s",
    async (state) => {
      fake.set(
        emulator("", {
          shell: (command) =>
            command.startsWith("getprop") ? "Pixel_9\n17\n1\n" : "mDisplayId=0 cur=100x200",
        }),
      );
      const platform = android({}, [], undefined, state === "removed");
      const { told, stop } = watching(platform);
      await until(() => told.length > 0, "the first list");
      if (state === "removed") rmSync(join(folder, "scrcpy-server"));
      await expect(
        platform.act("emulator-5554", {
          type: "text",
          at: { x: 0.5, y: 0.5 },
          text: "Grüße",
          replaces: true,
        }),
      ).rejects.toThrow(state === "removed" ? "ENOENT" : "Only short text");
      stop();
      expect(fake.commands.join("\n")).not.toContain("input ");
    },
  );

  test.each([false, true])("pastes and cleans up (replaces %s)", async (replaces) => {
    const written: string[] = [];
    let connectedBeforeInput = false;
    fake.set(
      emulator("Pixel_9\n17\n1\n", {
        shell: (command) =>
          command.startsWith("getprop")
            ? "Pixel_9\n17\n1\n"
            : command.startsWith("CLASSPATH")
              ? undefined
              : "",
        open: (_name, socket) =>
          void (async () => {
            connectedBeforeInput = !fake.commands.some((command) =>
              command.includes("keycombination"),
            );
            await readExactly(socket, askClipboard.length);
            socket.write(Buffer.from([0, 0, 0, 0, 3, ...Buffer.from("old")]));
            for (;;) {
              const head = await readExactly(socket, 14);
              const text = await readExactly(socket, head.readUInt32BE(10));
              written.push(text.toString());
              socket.write(Buffer.concat([Buffer.of(1), head.subarray(1, 9)]));
            }
          })().catch(() => {}),
      }),
    );
    const platform = android();
    const { told, stop } = watching(platform);
    await until(() => told.length > 0, "the first list");
    await platform.act("emulator-5554", { type: "text", text: "Grüße", replaces });
    expect(fake.commands.some((command) => command.includes("keycombination"))).toBe(replaces);
    expect(connectedBeforeInput).toBe(true);
    expect(written).toEqual(["Grüße", "old"]);
    const [path] = fake.pushed[0]!.path.split(",");
    expect(fake.commands.at(-1)).toBe(`rm -f ${path}`);
    expect(fake.commands.find((command) => command.startsWith("CLASSPATH"))).toContain(
      "video=false",
    );
    stop();
    await until(() => fake.openSockets === 0, "every connection to end");
  });

  test("sends no bytes when cancelled while connecting to install", async () => {
    let received = 0;
    fake.set(
      emulator("Pixel_9\n17\n1\n", {
        feed(command, socket) {
          if (!command.startsWith("cmd package install")) return false;
          socket.on("data", (bytes: Buffer) => {
            received += bytes.length;
            socket.end("Success\n");
          });
          socket.resume();
          return true;
        },
      }),
    );
    const platform = android();
    const { told, stop } = watching(platform);
    await until(() => told.length > 0, "the first list");
    const end = new AbortController();
    const waiting = platform.install(
      "emulator-5554",
      Readable.from([Buffer.alloc(2048)]),
      2048,
      end.signal,
    );
    end.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    stop();
    await until(() => fake.openSockets === 0, "every connection to end");
    expect(received).toBe(0);
  });

  test("installs an app from its bytes, and stops when it is told to", async () => {
    const got: Buffer[] = [];
    let answers = true;
    fake.set(
      emulator("Pixel_9\n17\n1\n", {
        feed: (command, socket) => {
          const [, size] = /^cmd package install .*-S (\d+)/.exec(command) ?? [];
          if (!size) return false;
          if (answers)
            void readExactly(socket, Number(size)).then((bytes) => {
              got.push(bytes);
              socket.end("Success\n");
            });
          else socket.resume();
          return true;
        },
      }),
    );
    const platform = android();
    const { told, stop } = watching(platform);
    await until(() => told.length > 0, "the first list");
    const bytes = Buffer.alloc(300_000, "app");
    const { signal } = new AbortController();
    await platform.install("emulator-5554", Readable.from([bytes]), bytes.length, signal);
    expect(Buffer.concat(got).equals(bytes)).toBe(true);
    answers = false;
    const end = new AbortController();
    const waiting = platform.install(
      "emulator-5554",
      Readable.from([bytes]),
      bytes.length,
      end.signal,
    );
    await until(
      () => fake.commands.filter((each) => each.startsWith("cmd")).length === 2,
      "it to start",
    );
    end.abort(new Error("The turn ended"));
    await expect(waiting).rejects.toThrow("The turn ended");
    stop();
    await until(() => fake.openSockets === 0, "every connection to end");
  });

  test("holds the screen sideways, and gives the turn back to the device the second time", () => {
    const settings = `settings() { if [ "$1" = get ]; then cat "$3"; else echo "$4" > "$3"; fi; }`;
    writeFileSync(join(folder, "accelerometer_rotation"), "1\n");
    writeFileSync(join(folder, "user_rotation"), "0\n");
    const turned = () => {
      execFileSync("sh", ["-c", `${settings}\n${turnCommand}`], { cwd: folder });
      return ["accelerometer_rotation", "user_rotation"].map((name) =>
        readFileSync(join(folder, name), "utf8").trim(),
      );
    };
    expect(turned()).toEqual(["0", "1"]);
    expect(turned()).toEqual(["1", "0"]);
  });

  test("says why a video ended", async () => {
    const shell = (command: string) =>
      command.startsWith("getprop")
        ? "Pixel_9\n17\n1\n"
        : "[server] ERROR: No encoder for Pantry\n";
    fake.set(emulator("", { shell }));
    const platform = android();
    const { told, stop } = watching(platform);
    await until(() => told.length > 0, "the first list");
    const problems: string[] = [];
    platform.video!("emulator-5554", "high", {
      size: () => {},
      picture: () => {},
      ended: (problem) => problems.push(problem),
    });
    await until(() => problems.length > 0, "the end");
    expect(problems).toEqual(["The device could not encode its screen"]);
    stop();
  });
});

test("conditions read the foreground app and a custom scale, then restore the phone after repeated changes", async () => {
  let scale = "1.234";
  let night = "auto";
  fake.set({
    serial: "usb-phone",
    state: "device",
    shell: (command) => {
      if (command.startsWith("getprop")) return "\n16\n1\nunit\nMaker\nPocket";
      if (command === "cmd uimode night") return "Night mode: " + night;
      if (command === "settings get system font_scale") return scale;
      if (command === "dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp'")
        return "mCurrentFocus=Window{1 u0 org.example.fruit/.Main}";
      if (command.startsWith("cmd uimode night ")) night = command.split(" ").at(-1)!;
      if (command.startsWith("settings put system font_scale ")) scale = command.split(" ").at(-1)!;
      return "";
    },
  });
  const platform = android();
  const { told, stop } = watching(platform);
  try {
    await until(() => !!told.at(-1)?.devices[0], "phone");
    const id = told.at(-1)!.devices[0]!.id;
    const set = (change?: Parameters<Android["conditions"]>[1]) =>
      platform.conditions(id, change, () => {});
    expect(await set()).toEqual({
      app: "org.example.fruit",
      available: ["appearance", "fontScale"],
      appearance: "auto",
      fontScale: 1.234,
    });
    await expect(set({ kind: "location", latitude: 1, longitude: 2 })).rejects.toThrow(
      "unavailable",
    );
    expect(await set({ kind: "appearance", value: "dark" })).toMatchObject({ appearance: "dark" });
    await set({ kind: "fontScale", value: 1.15 });
    await set({ kind: "fontScale", value: 2 });
    expect([scale, night]).toEqual(["2", "yes"]);
    await platform.phones.putBack(id);
    expect([scale, night]).toEqual(["1.234", "auto"]);
  } finally {
    stop();
  }
});

test.skipIf(process.platform === "win32")(
  "only the chosen emulator receives location, network and supported posture commands",
  async () => {
    const program = join(folder, "adb");
    writeFileSync(
      program,
      `#!/bin/sh
echo "$@" >> "$ANDROID_HOME/commands"
case "$*" in
 *"network status") echo "download speed: $(cat "$ANDROID_HOME/speed") bits/s"; echo "upload speed: $(cat "$ANDROID_HOME/speed") bits/s";;
 *"speed 256") echo 256000 > "$ANDROID_HOME/speed";;
esac
echo OK
`,
      { mode: 0o755 },
    );
    writeFileSync(join(folder, "speed"), "0");
    let state = 1;
    const target = emulator("", {
      shell: (command) => {
        if (command.startsWith("getprop")) return "Fold\n16\n1";
        if (command === "cmd device_state print-states")
          return "DeviceState{identifier=0, name='CLOSED'}\nDeviceState{identifier=1, name='OPENED'}";
        if (command === "cmd device_state state") return String(state);
        if (command.startsWith("cmd device_state state ")) state = Number(command.at(-1));
        return "";
      },
    });
    fake.set(target);
    const platform = android({ PATH: folder + ":/bin", ANDROID_HOME: folder });
    const { told, stop } = watching(platform);
    try {
      await until(() => !!told.at(-1)?.devices[0], "foldable");
      const set = (change: Parameters<Android["conditions"]>[1]) =>
        platform.conditions(target.serial, change, () => {});
      expect(await set({ kind: "location", latitude: -56, longitude: 18.75 })).toMatchObject({
        location: { latitude: -56, longitude: 18.75 },
      });
      expect(await set({ kind: "network", value: "slow" })).toMatchObject({ network: "slow" });
      expect(await set({ kind: "folded", value: true })).toMatchObject({ folded: true });
      expect(await set({ kind: "folded", value: false })).toMatchObject({ folded: false });
      const calls = readFileSync(join(folder, "commands"), "utf8");
      expect(calls).toContain("-s emulator-5554 emu geo fix 18.75 -56");
      expect(calls).toContain("-s emulator-5554 emu network speed 256");
    } finally {
      stop();
    }
  },
);
