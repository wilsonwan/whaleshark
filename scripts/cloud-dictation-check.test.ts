import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { startProvider } from "../apps/server/src/dictation/test-cloud.ts";
import { checkCloudDictation } from "./cloud-dictation-check.ts";

test("the manual check needs an explicit provider, key file and complete custom settings before loading audio", async () => {
  let loaded = false;
  const clip = async () => {
    loaded = true;
    return new Int16Array(1);
  };
  const custom = ["--provider", "custom", "--key-file", "unused"];
  for (const args of [
    [],
    ["--key", "bad"],
    ["--provider", "groq"],
    ["--provider", "other", "--key-file", "unused"],
    custom,
    [...custom, "--model", "demo"],
    [...custom, "--address", "http://127.0.0.1"],
    [...custom, "--address", "http://127.0.0.1", "--model", "bad model"],
    ["--provider", "groq", "--key-file", "unused", "--address", "http://127.0.0.1"],
  ]) {
    await expect(checkCloudDictation(args, clip)).rejects.toThrow("Usage");
  }
  await expect(
    checkCloudDictation([...custom, "--model", "demo", "--address", "http://192.168.1.1"], clip),
  ).rejects.toThrow("not allowed");
  expect(loaded).toBe(false);
});

test.each([undefined, "en"])("returns text for language %s", async (language) => {
  const root = mkdtempSync(join(tmpdir(), "ws-clip-"));
  const path = join(root, "key");
  const key = randomUUID();
  let correct = false;
  const server = await startProvider((req, res) => {
    correct = req.headers.authorization === `Bearer ${key}`;
    req.resume();
    res.end(JSON.stringify({ text: "a sample", language }));
  });
  try {
    const check = () =>
      checkCloudDictation(
        [
          "--provider",
          "custom",
          "--key-file",
          path,
          "--address",
          server.origin,
          "--model",
          "speech",
        ],
        async () => new Int16Array(16000),
      );
    writeFileSync(path, key + "\n", { mode: 0o600 });
    await expect(check()).rejects.toThrow("without a newline");
    writeFileSync(path, key);
    expect(await check()).toBe("a sample");
    expect(correct).toBe(true);
    expect(server.requests).toBe(1);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
