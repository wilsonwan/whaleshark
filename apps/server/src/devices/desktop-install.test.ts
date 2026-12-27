import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { testFile, chunkedSource } from "../dictation/test-downloads.ts";
import { temporaryFolder } from "../test-support.ts";
import { DesktopInstall, driverArchive } from "./desktop-install.ts";

test("the Linux binary archives have fixed release addresses and checksums", () => {
  const base =
    "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.86.0/cua-driver-rs-0.86.0-linux-";
  expect(driverArchive("x64")).toMatchObject({
    url: base + "x86_64-binary.tar.gz",
    sha256: "07b49e93c1b05f9f4d60f50ed25e01f0a8ef93ecffb65f255970075c3277afff",
  });
  expect(driverArchive("arm64")).toMatchObject({
    url: base + "arm64-binary.tar.gz",
    sha256: "70e048c6a0a0c5e07e9f9f04b3f004ade752c41d5a428b51b09603c8c6290281",
  });
  expect(driverArchive("ia32")).toBeUndefined();
});

test.skipIf(process.platform !== "linux")(
  "installation waits for consent, deletes a bad download and shares a good one across restarts",
  async () => {
    const { path, remove } = await temporaryFolder();
    onTestFinished(remove);
    writeFileSync(join(path, "cua-driver"), "example");
    const archive = execFileSync("tar", ["-czf", "-", "-C", path, "cua-driver"]);
    const file = {
      ...driverArchive(process.arch)!,
      sha256: testFile("test", archive).sha256,
      bytes: archive.length,
    };
    const source = chunkedSource(archive, archive.length, () => {});
    const get = vi.spyOn(source, "get");
    const signal = new AbortController().signal;
    const ask = vi.fn(async () => true);
    const make = () => new DesktopInstall(join(path, "data"), () => {}, file, source);
    await expect(make().program(async () => false, signal)).rejects.toThrow("declined");
    expect(get).not.toHaveBeenCalled();
    archive[0] = 0;
    await expect(make().program(ask, signal)).rejects.toThrow(/SHA-256.*deleted/);
    const directory = join(path, "data", "cua-driver", "0.86.0", process.arch);
    for (const name of [file.file, file.file + ".part", "cua-driver"])
      expect(existsSync(join(directory, name))).toBe(false);
    archive[0] = 31;
    const install = make();
    const [program, other] = await Promise.all([
      install.program(ask, signal),
      install.program(ask, signal),
    ]);
    expect(program).toBe(other);
    expect(await make().program(ask, signal)).toBe(program);
    expect(readFileSync(program, "utf8")).toBe("example");
    expect(get).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenCalledTimes(2);
  },
);
