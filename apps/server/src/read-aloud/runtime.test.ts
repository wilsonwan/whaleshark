import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import {
  unpackLibrary,
  voiceRuntimeFor,
  voiceRuntimes,
  voiceRuntimeVersion,
  type VoiceRuntime,
} from "./runtime.ts";
import { tgzOf } from "./test-tar.ts";
import { testVoiceRuntime } from "./test-voice.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "voice-runtime-"));
  folders.push(path);
  return path;
}

function archiveIn(dir: string, runtime: VoiceRuntime, content: Buffer): string {
  const path = join(dir, runtime.archive.file);
  writeFileSync(path, content);
  return path;
}

test("the runtime is the release of the onnxruntime-node version the server depends on", () => {
  const server = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { dependencies: Record<string, string> };
  expect(server.dependencies["onnxruntime-node"]).toBe(voiceRuntimeVersion);
  for (const [platform, runtime] of Object.entries(voiceRuntimes)) {
    expect(runtime.archive.url).toMatch(
      new RegExp(
        `^https://github\\.com/microsoft/onnxruntime/releases/download/v${voiceRuntimeVersion}/onnxruntime-linux-(x64|aarch64)-${voiceRuntimeVersion}\\.tgz$`,
      ),
    );
    expect(runtime.library.file).toBe("libonnxruntime.so.1");
    expect(runtime.library.member.startsWith(runtime.archive.file.replace(/\.tgz$/, "/"))).toBe(
      true,
    );
    expect(platform.startsWith("linux-")).toBe(true);
  }
});

test("only Linux on x64 and arm64 downloads a runtime", () => {
  expect(voiceRuntimeFor("linux", "x64")).toBe(voiceRuntimes["linux-x64"]);
  expect(voiceRuntimeFor("linux", "arm64")?.archive.file).toBe(
    `onnxruntime-linux-aarch64-${voiceRuntimeVersion}.tgz`,
  );
  expect(voiceRuntimeFor("darwin", "arm64")).toBeUndefined();
  expect(voiceRuntimeFor("win32", "x64")).toBeUndefined();
});

test("the library is unpacked to its place once it matches, with no part left", async () => {
  const dir = folder();
  const runtime = testVoiceRuntime("the library");
  const { member } = runtime.library;
  const archive = archiveIn(dir, runtime, tgzOf([{ name: member, content: "the library" }]));
  await unpackLibrary(archive, runtime.library, join(dir, "libonnxruntime.so.1"));
  expect(readFileSync(join(dir, "libonnxruntime.so.1"), "utf8")).toBe("the library");
  expect(readdirSync(dir).sort()).toEqual(["libonnxruntime.so.1", runtime.archive.file]);
});

test("a library that does not match, or is not in the archive, leaves nothing behind", async () => {
  const runtime = testVoiceRuntime("the library");
  const { member } = runtime.library;
  for (const entries of [
    [{ name: member, content: "another library" }],
    [{ name: member, content: "the library and more" }],
    [{ name: "elsewhere", content: "the library" }],
  ]) {
    const dir = folder();
    const archive = archiveIn(dir, runtime, tgzOf(entries));
    await expect(
      unpackLibrary(archive, runtime.library, join(dir, "libonnxruntime.so.1")),
    ).rejects.toMatchObject({ code: "checksum_mismatch" });
    expect(readdirSync(dir)).toEqual([runtime.archive.file]);
  }
});

test("an archive that is not gzip fails and leaves no part", async () => {
  const dir = folder();
  const runtime = testVoiceRuntime();
  const archive = archiveIn(dir, runtime, Buffer.from("not gzip"));
  await expect(
    unpackLibrary(archive, runtime.library, join(dir, "libonnxruntime.so.1")),
  ).rejects.toThrow();
  expect(existsSync(join(dir, "libonnxruntime.so.1.part"))).toBe(false);
});
