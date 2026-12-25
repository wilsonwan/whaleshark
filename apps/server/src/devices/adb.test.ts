import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { Adb, AdbRefused, AdbUnreachable, readDevices, type TrackedDevice } from "./adb.ts";
import { until } from "../terminals/test-terminals.ts";
import { FakeAdb } from "./test-adb.ts";

let fake: FakeAdb;
let adb: Adb;

beforeEach(async () => {
  fake = new FakeAdb();
  adb = new Adb(await fake.listen());
});
afterEach(() => fake.close());

describe("adb", () => {
  test("runs a command, and says why it cannot", async () => {
    fake.set({ serial: "emulator-5554", state: "device", shell: (command) => `ran ${command}` });
    expect((await adb.run("emulator-5554", "id")).toString()).toBe("ran id");
    await expect(adb.run("emulator-5554", "id", 3)).rejects.toThrow("answered too much");
    await expect(adb.run("emulator-5556", "id")).rejects.toThrow(
      new AdbRefused("adb or the device refused"),
    );
    await expect(adb.device("emulator-5554", "localabstract:none")).rejects.toThrow(AdbRefused);
    await until(() => fake.openSockets === 0, "every connection to end");
  });

  test("puts a file on the device", async () => {
    fake.set({ serial: "emulator-5554", state: "device" });
    const bytes = Buffer.alloc(150_000, "whaleshark");
    await adb.push("emulator-5554", bytes, "/data/local/tmp/a.jar");
    expect(fake.pushed).toEqual([{ path: "/data/local/tmp/a.jar,33188", bytes }]);
  });

  test("tells each change of the list until it is stopped, and the end of adb's server", async () => {
    const lists: TrackedDevice[][] = [];
    let ended = 0;
    const follow = () =>
      adb.track(
        (list) => lists.push(list),
        () => ended++,
      );
    const stop = await follow();
    await until(() => lists.length === 1, "the first list");
    fake.set({ serial: "emulator-5554", state: "offline" });
    await until(() => lists.length === 2, "the second list");
    expect(lists).toEqual([[], [{ serial: "emulator-5554", state: "offline", isWireless: false }]]);
    stop();
    await until(() => fake.trackers === 0, "the connection to end");
    expect(ended).toBe(0);
    await follow();
    await fake.close();
    await until(() => ended === 1, "the end to be told");
    await expect(adb.run("emulator-5554", "id")).rejects.toThrow(AdbUnreachable);
  });

  test("tells phones by cable from those over the network, also with a space in the name", () => {
    const rows = [
      "0A1B2C                 device usb:1-2 product:p model:P device:d transport_id:1",
      "192.168.0.7:5555       offline transport_id:2",
      "adb-0A1B2C-x1Y2z3._adb-tls-connect._tcp device product:p transport_id:3",
      "adb-0A1B2C-x1Y2z3 (2)._adb-tls-connect._tcp unauthorized transport_id:4",
      "0D4E5F                 no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-3 transport_id:5",
      "",
    ];
    expect(readDevices(rows.join("\n"))).toEqual([
      { serial: "0A1B2C", state: "device", isWireless: false },
      { serial: "192.168.0.7:5555", state: "offline", isWireless: true },
      { serial: "adb-0A1B2C-x1Y2z3._adb-tls-connect._tcp", state: "device", isWireless: true },
      {
        serial: "adb-0A1B2C-x1Y2z3 (2)._adb-tls-connect._tcp",
        state: "unauthorized",
        isWireless: true,
      },
      { serial: "0D4E5F", state: "no permissions", isWireless: false },
    ]);
  });
});
