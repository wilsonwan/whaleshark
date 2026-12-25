import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { avdFolder, readAvds, versionOf } from "./android-avds.ts";

const gigabyte = 1024 ** 3;

test("the emulators of a computer are read from their files", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-avds-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const add = (name: string, config: string, pointer = "avd.ini.encoding=UTF-8\n") => {
    mkdirSync(join(folder, `${name}.avd`));
    writeFileSync(join(folder, `${name}.avd`, "config.ini"), config);
    writeFileSync(join(folder, `${name}.ini`), pointer);
  };
  add(
    "Pixel_9",
    "avd.ini.displayname=Pixel 9 for tests\nhw.ramSize = 4096\nimage.sysdir.1=system-images/android-36/google_apis/x86_64/\n",
  );
  add("Small_phone", "hw.ramSize=1536M\r\n", "target=android-30\r\n");
  add("Big", "hw.ramSize=6G", `path=${join(folder, "Big.avd")}\ntarget=android-37.0\n`);
  add("Own", "image.sysdir.1=/srv/android-4/sdk/system-images/android-35/google_apis/x86_64/\n");
  writeFileSync(join(folder, "Gone.ini"), "path=/nowhere/Gone.avd\n");
  writeFileSync(join(folder, "-gpu host.ini"), "");
  const found = await readAvds(folder);
  expect(found.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    { name: "Big", title: "Big", version: "17", memory: 8 * gigabyte, folder },
    { name: "Own", title: "Own", version: "15", memory: 4 * gigabyte, folder },
    { name: "Pixel_9", title: "Pixel 9 for tests", version: "16", memory: 6 * gigabyte, folder },
    { name: "Small_phone", title: "Small phone", version: "11", memory: 4 * gigabyte, folder },
  ]);
  expect(await readAvds(join(folder, "none"))).toEqual([]);
});

test("they are looked for where Android's own tools keep them", () => {
  expect(avdFolder({}, "/home/robin")).toBe("/home/robin/.android/avd");
  expect(avdFolder({ ANDROID_USER_HOME: "/data/android" }, "/home/robin")).toBe(
    "/data/android/avd",
  );
  expect(avdFolder({ ANDROID_AVD_HOME: "/data/avds" }, "/home/robin")).toBe("/data/avds");
});

test("a version is the one that people know", () => {
  expect([28, 30, 31, 32, 33, 37].map(versionOf)).toEqual(["9", "11", "12", "12", "13", "17"]);
  expect(versionOf(0)).toBeUndefined();
});
