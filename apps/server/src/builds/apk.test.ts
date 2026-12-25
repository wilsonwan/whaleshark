import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { appOf, NotAnApp } from "./apk.ts";
import { otherArchive, testApk } from "./test-apk.ts";

async function read(bytes: Buffer): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), "ws-apk-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const path = join(folder, "app.apk");
  writeFileSync(path, bytes);
  const file = await open(path);
  try {
    return await appOf(file, bytes.length);
  } finally {
    await file.close();
  }
}

test("the name of an app is read from both kinds of text and packing", async () => {
  for (const isUtf8 of [true, false])
    for (const isDeflated of [true, false])
      expect(await read(testApk("com.example.pantry", { isUtf8, isDeflated }))).toBe(
        "com.example.pantry",
      );
});

test("a file that is no app is refused, however it is broken", async () => {
  const whole = testApk();
  const broken = [
    Buffer.alloc(0),
    Buffer.from("PK no archive"),
    otherArchive,
    whole.subarray(0, whole.length - 30),
    whole.subarray(40),
    testApk("com.example.pantry; reboot"),
    testApk("pantry"),
  ];
  for (const bytes of broken) await expect(read(bytes)).rejects.toBeInstanceOf(NotAnApp);
  for (let at = 0; at < whole.length; at++) {
    const changed = Buffer.from(whole);
    changed[at] = 0xff;
    const app = await read(changed).catch((error: unknown) => error);
    if (typeof app !== "string") expect(app).toBeInstanceOf(NotAnApp);
  }
});
