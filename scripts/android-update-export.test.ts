import { expect, test } from "vite-plus/test";
import { updateExamples } from "./android-update-export.ts";

test("the examples hold good and bad cases that the desktop app tells apart", () => {
  const { lists, signatures } = updateExamples();
  expect(signatures.filter(({ ok }) => ok).map(({ name }) => name)).toEqual([
    "good",
    "no final newline",
    "carriage returns",
    "key without a newline",
  ]);
  expect(lists.filter(({ apk }) => apk).map(({ name }) => name)).toEqual([
    "today's files",
    "extra file first",
    "extra file in the middle",
    "extra file last",
    "reversed",
    "only the APK",
    "without Whaleshark-1.2.3-x86_64.AppImage",
    "without Whaleshark-Setup-1.2.3-x64.exe",
    "without server-release.json",
    "without whaleshark-android-1.2.3.apk.sha256",
    "without whaleshark-server-1.2.3-linux-arm64.tar.gz",
    "without whaleshark-server-1.2.3-linux-x64.tar.gz",
    "names that differ in case",
    "name of 128 characters",
    "every allowed character",
    "both versions",
    "at the size limit",
  ]);
  expect(lists.filter(({ files, apk }) => files && !apk).map(({ name }) => name)).toEqual([
    "everything but the APK",
    "empty",
    "another version",
    "another version's APK",
  ]);
  const size = (wanted: string) => lists.find(({ name }) => name === wanted)!.sums.length;
  expect(size("at the size limit")).toBe(4096);
  expect(size("over the size limit")).toBe(4097);
});
