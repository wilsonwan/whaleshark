import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { temporaryFolder } from "./ssh/test-support";
import { ChoiceStore } from "./wsl/choice";
import { windowsServer, windowsLocal } from "./windows-server";

let folder: string;
let preference: string;
const system = "{12345678-abcd-4321-9876-1234567890ab}";

beforeEach(async () => {
  const temp = await temporaryFolder();
  onTestFinished(temp.remove);
  folder = temp.path;
  preference = join(folder, "windows-server.json");
});

test("a fresh profile uses Windows without a Linux probe", () => {
  expect(windowsServer(folder).active).toBe("windows");
  writeFileSync(join(folder, "linux-system.json"), JSON.stringify({ system: "invalid" }));
  expect(windowsServer(folder).active).toBe("windows");
  writeFileSync(join(folder, "linux-setup.json"), "{}");
  expect(windowsServer(folder).active).toBe("wsl");
});

test.each([true, false])(
  "a saved Linux choice with served %s survives malformed preferences",
  (served) => {
    new ChoiceStore(folder).write({ system, served });
    expect(windowsServer(folder).active).toBe("wsl");
    for (const text of ["{", "null", "{}", '{"mode":"linux"}']) {
      writeFileSync(preference, text);
      expect(windowsServer(folder).active).toBe("wsl");
    }
  },
);

test("both directions take effect on restart and leave each system intact", () => {
  const linux = new ChoiceStore(folder);
  linux.write({ system, served: false });
  const setup = join(folder, "linux-setup.json");
  writeFileSync(setup, "{}");
  const data = join(folder, "server.db");
  writeFileSync(data, "projects");
  for (const mode of ["windows", "wsl"] as const) {
    const app = windowsServer(folder);
    expect(app.active).not.toBe(mode);
    expect(app.choose(mode)).toEqual({ ok: true });
    expect(app.active).not.toBe(mode);
    expect(app.selected()).toBe(mode);
    expect(JSON.parse(readFileSync(preference, "utf8"))).toEqual({ mode });
    expect(windowsServer(folder).active).toBe(mode);
    expect(linux.read()).toEqual({ system, served: false });
    expect(readFileSync(setup, "utf8")).toBe("{}");
    expect(readFileSync(data, "utf8")).toBe("projects");
  }
});

test("a failed save keeps the last saved choice and gives a reason", () => {
  const usedLinux = vi.fn(() => false);
  const app = windowsServer(folder, {
    read: () => '{"mode":"wsl"}',
    usedLinux,
    save: () => {
      throw new Error("locked");
    },
  });
  expect(usedLinux).not.toHaveBeenCalled();
  expect(app.choose("windows")).toMatchObject({
    ok: false,
    message: expect.stringMatching(/write access/),
  });
  expect(app.selected()).toBe("wsl");
  expect(app.active).toBe("wsl");
});

test("only a packaged default Windows x64 instance may start a native child", () => {
  const app = {
    platform: "windows",
    arch: "x64",
    smoke: false,
    packaged: true,
    instance: "default",
    folder,
  } as const;
  expect(windowsLocal(app)?.canStart).toBe(true);
  expect(windowsLocal({ ...app, instance: "other" })?.canStart).toBe(false);
  expect(windowsLocal({ ...app, packaged: false })?.canStart).toBe(false);
  expect(windowsLocal({ ...app, arch: "arm64" })?.canStart).toBe(false);
  expect(windowsLocal({ ...app, smoke: true })).toBeUndefined();
  expect(windowsLocal({ ...app, platform: "linux" })).toBeUndefined();
  windowsServer(folder).choose("wsl");
  expect(windowsLocal(app)?.canStart).toBe(false);
});
