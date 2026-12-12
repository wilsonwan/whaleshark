import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { useWindowlessSubsystem } from "./windows-helper.ts";

test("the helper build changes only a PE console subsystem", ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "helper.exe"),
    image = Buffer.alloc(512);
  function reject() {
    writeFileSync(path, image);
    expect(() => useWindowlessSubsystem(path)).toThrow();
    expect(readFileSync(path)).toEqual(image);
  }
  reject();
  image.write("MZ");
  image.writeUInt32LE(128, 60);
  reject();
  image.write("PE", 128);
  reject();
  image.writeUInt16LE(3, 220);
  image.write("NZ");
  reject();
  image.write("MZ");
  image.write("PX", 128);
  reject();
  image.write("PE", 128);
  writeFileSync(path, image);
  useWindowlessSubsystem(path);
  image.writeUInt16LE(2, 220);
  expect(readFileSync(path)).toEqual(image);
});
