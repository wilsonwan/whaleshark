import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { enableSystemdScript, noSystemd } from "./scripts";

let folder: string;
let file: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-"));
  file = join(folder, "wsl.conf");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const script = (systemd = "/bin/sh") =>
  enableSystemdScript
    .replaceAll("/etc/wsl.conf", file)
    .replaceAll("/usr/lib/systemd/systemd", systemd)
    .replaceAll("/lib/systemd/systemd", systemd);
const run = () => execFileSync("/bin/sh", ["-c", script()]);

test.each([
  ["[boot]\nsystemd=false\n", "[boot]\nsystemd=true\n"],
  [
    "[user]\ndefault=me\n\n[Boot]\ncommand=service x start\n Systemd = false\n[network]\nsystemd=kept\n",
    "[user]\ndefault=me\n\n[Boot]\nsystemd=true\ncommand=service x start\n[network]\nsystemd=kept\n",
  ],
  ["[user]\ndefault=me\n", "[user]\ndefault=me\n\n[boot]\nsystemd=true\n"],
])("turns systemd on and keeps the rest of %j", (before, after) => {
  writeFileSync(file, before);
  run();
  expect(readFileSync(file, "utf8")).toBe(after);
  expect(readFileSync(file + ".before-whaleshark", "utf8")).toBe(before);
  run();
  expect(readFileSync(file, "utf8")).toBe(after);
});

test("makes the file where there is none", () => {
  run();
  expect(readFileSync(file, "utf8")).toBe("[boot]\nsystemd=true\n");
});

test("changes nothing in a system without systemd", () => {
  expect(spawnSync("/bin/sh", ["-c", script("/nowhere")]).status).toBe(noSystemd);
  expect(existsSync(file)).toBe(false);
});
