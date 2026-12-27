import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceSetup, EmulatorSettings } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { serveContent, TestClock } from "../dictation/test-downloads.ts";
import { until } from "../terminals/test-terminals.ts";
import type { ToolPart } from "./android-catalogue.ts";
import { AndroidSetup } from "./android-setup.ts";
import { archives, licences, startGoogle } from "./test-catalogue.ts";

const linux = { platform: "linux", arch: "x64" } as const;
const emulatorPath = "/android/repository/emulator-linux.zip";
const gigabyte = 1024 ** 3;

async function setup(parts: ToolPart[] = ["adb", "emulator", "system"], free = 100 * gigabyte) {
  const folder = join(mkdtempSync(join(tmpdir(), "ws-setup-")), "android");
  const google = await startGoogle();
  const clock = new TestClock();
  const installed: boolean[] = [];
  const emulators: EmulatorSettings[] = [];
  const versions = ["17"];
  const logs: string[] = [];
  const states: (DeviceSetup | undefined)[] = [];
  let missing = parts;
  const make = () =>
    new AndroidSetup({
      folder,
      clock,
      host: linux,
      source: google.source,
      log: (line) => logs.push(line),
      freeDisk: async () => free,
      missing: async () => missing,
      versions: () => (missing.length ? [] : versions),
      installed: async (isForEmulators, emulator) => {
        missing = [];
        installed.push(isForEmulators);
        if (emulator) emulators.push(emulator);
      },
    });
  const tools = make();
  tools.watch(() => states.push(tools.state(missing)));
  onTestFinished(async () => {
    await tools.close();
    await google.close();
    rmSync(join(folder, ".."), { recursive: true });
  });
  const has = (path: string) => existsSync(join(folder, path));
  const now = () => tools.state(missing);
  const start = async () => tools.install((await tools.offer()).offer);
  return {
    folder,
    google,
    clock,
    tools,
    make,
    installed,
    emulators,
    logs,
    states,
    has,
    now,
    start,
  };
}

const systemPath = "sdk/system-images/android-37.2/google_apis/x86_64/system.img";

describe("installing the Android tools", () => {
  test("the offer has the size and the terms, and says what it is for", async () => {
    const at = await setup();
    expect(at.now()).toEqual({ for: "emulators" });
    const { download, disk, terms } = await at.tools.offer();
    const total = Object.values(archives).reduce((sum, { length }) => sum + length, 0);
    expect(download).toBe(total);
    expect(disk).toBeGreaterThan(4 * gigabyte);
    expect(terms).toBe(licences["android-sdk-license"]);
    expect(at.has(".")).toBe(false);
  });

  test("everything goes into the folder of the server, and nothing else stays", async () => {
    const at = await setup();
    await at.start();
    expect(at.now()?.progress).toBeDefined();
    await until(() => at.installed.length > 0, "the end of the installation");
    await until(() => at.now() === undefined, "nothing to be missing");
    expect(at.installed).toEqual([true]);
    for (const path of ["sdk/platform-tools/adb", "sdk/emulator/emulator", systemPath])
      expect(at.has(path)).toBe(true);
    expect(at.has("downloads")).toBe(false);
    expect(at.has("unpacking")).toBe(false);
    expect(at.states.some((state) => state?.progress?.isUnpacking)).toBe(true);
  });

  test("only what is missing is installed", async () => {
    const at = await setup(["adb"]);
    expect(at.now()).toEqual({ for: "phones" });
    expect((await at.tools.offer()).disk).toBeLessThan(gigabyte);
    await at.start();
    await until(() => at.installed.length > 0, "the end of the installation");
    expect(at.installed).toEqual([false]);
    expect(at.has("sdk/emulator")).toBe(false);
  });

  test("an offer that is not the same any more installs nothing", async () => {
    const at = await setup();
    await expect(at.tools.install("another")).rejects.toThrow("Look at it once more");
    expect(at.now()).toEqual({ for: "emulators" });
  });

  test("too little space is said before anything is downloaded", async () => {
    const at = await setup(undefined, 5 * gigabyte);
    await expect(at.start()).rejects.toThrow(
      "This needs 9 GB of free space on the disk. There are 5 GB.",
    );
    expect(at.google.requests.filter(({ path }) => path.endsWith(".zip"))).toEqual([]);
  });

  test("Google's lists are read again after they could not be read", async () => {
    const at = await setup();
    at.google.list(false);
    await expect(at.tools.offer()).rejects.toThrow("cannot be read now");
    at.google.list(true);
    await at.tools.offer();
  });

  test("it goes on by itself after the connection was lost", async () => {
    const at = await setup();
    let isLost = true;
    at.google.route(emulatorPath, (request, response) =>
      serveContent(archives.emulator, request, response, isLost ? { endAfter: 50 } : {}),
    );
    await at.start();
    await until(() => at.clock.delays.includes(5_000), "the wait for another try");
    isLost = false;
    at.clock.advance(5_000);
    await until(() => at.installed.length > 0, "the end of the installation");
    expect(at.google.requests.filter(({ path }) => path === emulatorPath)).toEqual([
      { path: emulatorPath, range: undefined },
      { path: emulatorPath, range: "bytes=50-" },
    ]);
  });

  test("it gives up after some tries, says why, and another installation goes on there", async () => {
    const at = await setup();
    at.google.route(emulatorPath, (_request, response) => void response.writeHead(503).end());
    await at.start();
    for (const wait of [5_000, 15_000, 45_000, 120_000]) {
      await until(() => at.clock.delays.at(-1) === wait, "the wait for another try");
      at.clock.advance(wait);
    }
    await until(() => !at.now()?.progress, "the installation to fail");
    expect(at.now()).toEqual({
      for: "emulators",
      problem: "The connection to Google was lost. Try it again, and it goes on where it stopped.",
    });
    at.google.route(emulatorPath, (request, response) =>
      serveContent(archives.emulator, request, response),
    );
    await at.start();
    expect(at.now()?.problem).toBeUndefined();
    await until(() => at.installed.length > 0, "the end of the installation");
    const adb = at.google.requests.filter(({ path }) => path.endsWith("adb-linux.zip"));
    expect(adb).toHaveLength(1);
  });

  test("a damaged file is not unpacked", async () => {
    const at = await setup(["adb"]);
    const broken = Buffer.from(archives.adb);
    broken[40]! ^= 1;
    at.google.route("/android/repository/adb-linux.zip", (request, response) =>
      serveContent(broken, request, response),
    );
    await at.start();
    await until(() => !at.now()?.progress, "the installation to fail");
    expect(at.now()?.problem).toBe("What came from Google was damaged. Try it again.");
    expect(at.has("sdk")).toBe(false);
  });

  test("cancelling removes what was downloaded, and a stop of the server keeps it", async () => {
    const at = await setup();
    const hold = () =>
      at.google.route(emulatorPath, (request, response) =>
        serveContent(archives.emulator, request, response, { holdAfter: 50 }),
      );
    const asked = () => at.google.requests.filter(({ path }) => path === emulatorPath).length;
    hold();
    await at.start();
    await until(() => asked() === 1, "the second file");
    await at.tools.cancel();
    expect(at.now()).toEqual({ for: "emulators" });
    expect(at.has("downloads")).toBe(false);

    await at.start();
    await until(() => asked() === 2, "the second file");
    await at.tools.close();
    expect(at.has("downloads/adb-linux.zip")).toBe(true);
    expect(at.has("sdk")).toBe(false);
  });

  test("what an earlier installation left half unpacked is replaced", async () => {
    const at = await setup();
    for (const path of ["unpacking/emulator", "sdk/emulator"]) {
      mkdirSync(join(at.folder, path), { recursive: true });
      writeFileSync(join(at.folder, path, "old"), "");
    }
    await at.start();
    await until(() => at.installed.length > 0, "the end of the installation");
    expect(at.has("sdk/emulator/old")).toBe(false);
    expect(at.has("sdk/emulator/emulator")).toBe(true);
  });

  test("only the same emulator can retry while Android downloads", async () => {
    const at = await setup([]);
    const path = "/android/repository/sys-img/google_apis/older.zip";
    at.google.route(path, (request, response) =>
      serveContent(archives.system, request, response, { holdAfter: 50 }),
    );
    const phone = { size: "phone", version: "15" } as const;
    const { offer } = await at.tools.offer("15");
    await at.tools.install(offer, phone);
    await until(() => at.google.requests.some((request) => request.path === path), "the download");
    await at.tools.install(offer, { ...phone });
    await expect(at.tools.install(offer, { ...phone, size: "tablet" })).rejects.toThrow(
      "Something else is being installed",
    );
    await expect(at.tools.install(offer, { ...phone, memory: 4 })).rejects.toThrow(
      "Something else is being installed",
    );
  });

  test("an installation that starts during the disk check also blocks another emulator", async () => {
    const at = await setup([]);
    const { offer } = await at.tools.offer("15");
    const first = at.tools.install(offer, { size: "phone", version: "15" });
    const second = at.tools.install(offer, { size: "tablet", version: "15" });
    await first;
    await expect(second).rejects.toThrow("Something else is being installed");
  });

  test("another version of Android is installed for one emulator", async () => {
    const at = await setup([]);
    expect(at.now()).toBeUndefined();
    expect(await at.tools.moreVersions()).toEqual([
      { version: "15", download: archives.system.length },
    ]);
    const tablet = { size: "tablet", version: "15" } as const;
    const { offer, download } = await at.tools.offer("15");
    expect(download).toBe(archives.system.length);
    await at.tools.install(offer, tablet);
    expect(at.now()).toMatchObject({ for: "emulators", version: "15" });
    await expect(at.tools.install(offer, { size: "phone", version: "14" })).rejects.toThrow(
      "Something else is being installed",
    );
    await until(() => at.emulators.length > 0, "the end of the installation");
    expect(at.emulators).toEqual([tablet]);
    expect(at.has("sdk/system-images/android-35/google_apis/x86_64/system.img")).toBe(true);
    await expect(at.tools.offer("17")).rejects.toThrow("are there already");
    await expect(at.tools.offer("9")).rejects.toThrow("cannot be read now");
  });

  test("a version that could not be installed says so until the next installation", async () => {
    const at = await setup([]);
    const path = "/android/repository/sys-img/google_apis/older.zip";
    at.google.route(path, (request, response) =>
      serveContent(Buffer.alloc(archives.system.length), request, response),
    );
    const phone = { size: "phone", version: "15" } as const;
    await at.tools.install((await at.tools.offer("15")).offer, phone);
    await until(() => !at.now()?.progress, "the installation to fail");
    expect(at.now()).toEqual({
      for: "emulators",
      version: "15",
      problem: "What came from Google was damaged. Try it again.",
    });
    at.google.route(path, (request, response) => serveContent(archives.system, request, response));
    await at.tools.install((await at.tools.offer("15")).offer, phone);
    await until(() => at.emulators.length > 0, "the end of the installation");
    await until(() => at.now() === undefined, "nothing to be missing");
  });
});
