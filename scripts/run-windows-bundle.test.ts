import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { launcherCommand, runWindowsBundle } from "./run-windows-bundle.ts";

test("the launcher's path and arguments are quoted whole for cmd.exe", () => {
  expect(
    launcherCommand("C:\\a b\\whaleshark-server.cmd", ["run", "--data-dir", "C:\\t x\\d"]),
  ).toBe('""C:\\a b\\whaleshark-server.cmd" "run" "--data-dir" "C:\\t x\\d""');
  expect(() => launcherCommand("C:\\a\\x.cmd", ['a"b'])).toThrow("cannot be passed to cmd.exe");
  expect(() => launcherCommand("C:\\a\\x.cmd", ["%PATH%"])).toThrow("cannot be passed");
});

test.skipIf(process.platform === "win32")("another system than Windows is refused", async () => {
  await expect(runWindowsBundle("/nowhere", () => {})).rejects.toThrow("runs on Windows only");
});

test("the check imports only Node's own modules, so that the bundle's Node can run it alone", () => {
  const text = readFileSync("scripts/run-windows-bundle.ts", "utf8").split("export const")[0] ?? "";
  const froms = [...text.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
  expect(froms.length).toBeGreaterThan(3);
  expect(froms.every((from) => from?.startsWith("node:"))).toBe(true);
});
