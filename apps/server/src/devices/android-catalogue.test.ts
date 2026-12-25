import { expect, test } from "vite-plus/test";
import { AndroidCatalogue, NoCatalogue, type Host } from "./android-catalogue.ts";
import { licences, listOf } from "./test-catalogue.ts";

const linux: Host = { platform: "linux", arch: "x64" };
const mac: Host = { platform: "darwin", arch: "arm64" };
const file = (name: string, os?: string, arch?: string) => ({
  file: name,
  bytes: Buffer.from(name),
  ...(os && { os }),
  ...(arch && { arch }),
});
const emulators = (name: string) => [
  file(`${name}-linux.zip`, "linux", "x64"),
  file(`${name}-mac-intel.zip`, "macosx", "x64"),
  file(`${name}-mac.zip`, "macosx", "aarch64"),
];
const system = (version: string, abi: string) =>
  `system-images;android-${version};google_apis;${abi}`;
const arm = "android-sdk-arm-dbt-license";
const preview = { channel: 2, licence: "android-sdk-preview-license" };

const google = new AndroidCatalogue([
  {
    files: "https://example.com/",
    text: listOf([
      { path: "emulator", revision: [37, 4, 5], ...preview, archives: emulators("dev") },
      { path: "emulator", revision: [37, 3, 9], archives: emulators("old") },
      { path: "emulator", revision: [37, 3, 10], archives: emulators("new") },
      { path: "emulators;1", revision: [99, 0, 0], archives: emulators("other") },
      {
        path: "platform-tools",
        revision: [37, 0, 3],
        archives: [file("adb-linux.zip", "linux"), file("adb-mac.zip", "macosx")],
      },
    ]),
  },
  {
    files: "https://example.com/images/",
    text: listOf([
      { path: system("37.0", "x86_64"), revision: [9, 0, 0], archives: [file("x37.0.zip")] },
      { path: system("37.2", "x86_64"), revision: [1, 0, 0], archives: [file("x37.2.zip")] },
      { path: system("36", "x86_64"), revision: [7, 0, 0], archives: [file("x36.zip")] },
      { path: system("38.0-beta2", "x86_64"), revision: [1, 0, 0], archives: [file("x38.zip")] },
      {
        path: system("37.2", "arm64-v8a"),
        revision: [1, 0, 0],
        licence: arm,
        archives: [file("arm37.2.zip")],
      },
    ]),
  },
]);

test("the newest of each that is no preview is chosen for the computer", () => {
  const { packages, terms } = google.tools(["adb", "emulator", "system"], linux);
  expect(packages.map(({ url, folder, root }) => [url, folder, root])).toEqual([
    ["https://example.com/adb-linux.zip", "platform-tools", "platform-tools"],
    ["https://example.com/new-linux.zip", "emulator", "emulator"],
    [
      "https://example.com/images/x37.2.zip",
      "system-images/android-37.2/google_apis/x86_64",
      "x86_64",
    ],
  ]);
  expect(terms).toBe(licences["android-sdk-license"]);
});

test("every licence of what is chosen is among the terms once", () => {
  const { packages, terms } = google.tools(["adb", "emulator", "system"], mac);
  expect(packages.map((each) => each.file)).toEqual(["adb-mac.zip", "new-mac.zip", "arm37.2.zip"]);
  expect(terms).toBe(`${licences["android-sdk-license"]}\n\n${licences[arm]}`);
});

test("each version of Android is listed once, and can be had", () => {
  expect(google.versions(linux)).toEqual([
    { version: "17", download: "x37.2.zip".length },
    { version: "16", download: "x36.zip".length },
  ]);
  expect(google.versions(mac).map(({ version }) => version)).toEqual(["17"]);
  expect(google.versions({ platform: "win32", arch: "x64" })).toEqual([]);
  expect(google.tools(["system"], linux, "16").packages[0]!.file).toBe("x36.zip");
  expect(() => google.tools(["system"], linux, "12")).toThrow(NoCatalogue);
});

test("a computer for which Google has nothing, and lists that lack something, are said", () => {
  expect(() => google.tools(["adb"], { platform: "linux", arch: "arm64" })).toThrow(NoCatalogue);
  const empty = new AndroidCatalogue([{ files: "https://example.com/", text: "<html>" }]);
  expect(() => empty.tools(["adb"], linux)).toThrow(NoCatalogue);
});

test("a file with an odd name or checksum is left out", () => {
  const text = listOf([
    { path: "platform-tools", revision: [1, 0, 0], archives: [file("adb.zip", "linux")] },
  ]);
  for (const odd of [
    text.replace("adb.zip", "../adb.zip"),
    text.replace("adb.zip", "https://example.org/adb.zip"),
    text.replace(/[\da-f]{40}/, "123"),
    text.replace(/<size>\d+/, "<size>many"),
  ])
    expect(() =>
      new AndroidCatalogue([{ files: "https://example.com/", text: odd }]).tools(["adb"], linux),
    ).toThrow(NoCatalogue);
});
