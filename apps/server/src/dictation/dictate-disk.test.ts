import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  connect,
  dataDir,
  home,
  root,
  start,
  stop,
  useSessionServers,
} from "../test-session-server.ts";
import { startProvider } from "./test-cloud.ts";
import { base64, speech } from "./dictate-support.ts";
import { placeTestModels } from "./test-dictation.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

function needles(signature: Buffer): Buffer[] {
  const variants = [0, 1, 2].map((offset) =>
    Buffer.concat([Buffer.alloc(offset), signature])
      .toString("base64")
      .slice(4, -4),
  );
  return [signature, ...variants.map((text) => Buffer.from(text))];
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return entry.isFile() ? [path] : [];
  });
}

function leaks(folders: string[], texts: string[], signature: Buffer): string[] {
  const found = needles(signature);
  const holds = (content: Buffer) => found.some((needle) => content.includes(needle));
  return [
    ...folders.flatMap(filesUnder).filter((path) => holds(readFileSync(path))),
    ...texts.flatMap((text, index) => (holds(Buffer.from(text)) ? [`output ${index}`] : [])),
  ];
}

describe("the scan for a signature", () => {
  test("finds it raw and in base64 at each alignment, in files and in output", () => {
    const folder = mkdtempSync(join(tmpdir(), "ws-scan-"));
    try {
      const signature = randomBytes(4096);
      expect(leaks([folder], [], signature)).toEqual([]);
      const variants = needles(signature);
      variants.forEach((needle, index) =>
        writeFileSync(join(folder, `file-${index}`), Buffer.concat([Buffer.from("abc"), needle])),
      );
      expect(leaks([folder], [], signature)).toHaveLength(variants.length);
      expect(leaks([], [`before ${signature.toString("latin1")}`], signature)).toEqual([]);
      expect(leaks([], [`before ${variants[2]?.toString()}`], signature)).toEqual(["output 0"]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("audio never touches disk", () => {
  test("20 s of audio with a signature leave it in no file of the data folder, the home or the temporary folder, nor in the server's output", async () => {
    const temporary = join(root, "tmp");
    mkdirSync(temporary, { mode: 0o700 });
    placeTestModels(dataDir);
    const server = await start("dictation", { TMPDIR: temporary });
    const client = await connect();
    await client.client.call("dictation.configure", { model: "live", device: "cpu" });
    const { dictation } = await client.client.call("dictation.begin", {});
    const signature = randomBytes(4096);
    const audio = speech(20_000);
    audio.set(
      new Int16Array(signature.buffer.slice(signature.byteOffset, signature.byteOffset + 4096)),
      32_000,
    );
    for (let from = 0, seq = 0; from < audio.length; from += 3200, seq++) {
      const chunk = audio.subarray(from, from + 3200);
      const pcm = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("base64");
      await client.client.call("dictation.audio", { dictation, seq, pcm });
    }
    await client.client.call("dictation.finish", { dictation });
    await client.waitForEvent(
      (event) => event.name === "dictation.ended" && event.data.dictation === dictation,
      30_000,
    );
    const texts = client.events.flatMap((event) =>
      event.name === "dictation.text" ? [event] : [],
    );
    expect(texts.length).toBeGreaterThan(0);
    await stop(server);
    expect(
      leaks([dataDir, home, temporary], [server.stdout(), server.stderr()], signature),
    ).toEqual([]);
  });
});

test.each([200, 500])(
  "a cloud dictation through the socket keeps audio and the key private on a %i reply",
  async (status) => {
    const temporary = join(root, "tmp");
    mkdirSync(temporary, { mode: 0o700 });
    placeTestModels(dataDir);
    const secret = randomBytes(32).toString("hex");
    const signature = randomBytes(4096);
    const audio = speech(1000);
    Buffer.from(audio.buffer).set(signature, 8000);
    const folders = [dataDir, home, temporary];
    const keyPath = join(dataDir, "dictation", "keys", "custom");
    let received = false;
    let during: string[] = [];
    let files: string[] = [];
    const provider = await startProvider(async (req, res) => {
      const body: Buffer[] = [];
      for await (const chunk of req) body.push(chunk);
      received =
        Buffer.concat(body).includes(signature) && req.headers.authorization === `Bearer ${secret}`;
      during = leaks(folders, [], signature);
      files = folders.flatMap(filesUnder);
      res
        .writeHead(status)
        .end(
          JSON.stringify(
            status === 200
              ? { text: `  it works ${secret}` }
              : { error: { message: `failed\n${secret}` } },
          ),
        );
    });
    try {
      const server = await start("dictation", {
        TMPDIR: temporary,
        WHALESHARK_TERMINAL_HOST: "detached",
      });
      const connection = await connect();
      const { client, events, socket } = connection;
      const replies: Buffer[] = [];
      socket.on("data", (chunk) => replies.push(Buffer.from(chunk)));
      const address = provider.origin + "/v1";
      const choice = { provider: "custom" } as const;
      await client.call("dictation.subscribe", {});
      await client.call("dictation.configure", {
        ...choice,
        customAddress: address,
        cloudModels: { custom: "test" },
      });
      await expect(
        client.call("dictation.setKey", { ...choice, key: secret + "\n" }),
      ).rejects.toMatchObject({ failure: { code: "invalid_params" } });
      await client.call("dictation.setKey", { ...choice, key: secret });
      await expect(client.call("dictation.begin", {})).rejects.toMatchObject({
        failure: { code: "cloud_consent_needed" },
      });
      expect(provider.requests).toBe(0);
      await client.call("dictation.consent", { ...choice, address });
      const { dictation } = await client.call("dictation.begin", {});
      await connection.waitForEvent(
        (event) => event.name === "dictation.changed" && event.data.engine.state === "ready",
        30_000,
      );
      const before = folders.flatMap(filesUnder);
      await client.call("dictation.audio", { dictation, seq: 0, pcm: base64(audio) });
      await client.call("dictation.finish", { dictation });
      const end = await connection.waitForEvent(
        (event) => event.name === "dictation.ended" && event.data.dictation === dictation,
        30_000,
      );
      expect(received).toBe(true);
      expect(provider.requests).toBe(1);
      expect(during.length).toBe(0);
      expect(files.filter((path) => !before.includes(path)).length).toBe(0);
      expect(files.some((path) => path.includes(secret))).toBe(false);
      const output = Buffer.concat(replies);
      expect(output.includes(secret)).toBe(false);
      expect(end).toMatchObject({ data: { reason: status === 200 ? "finished" : "failed" } });
      const texts = events.flatMap((event) =>
        event.name === "dictation.text" ? [event.data.text] : [],
      );
      expect(texts).toEqual(status === 200 ? ["it works"] : []);
      await stop(server);
      const logs = [server.stdout(), server.stderr(), output.toString()];
      expect(leaks(folders, logs, signature).length).toBe(0);
      expect(leaks(folders, logs, Buffer.from(secret)).every((path) => path === keyPath)).toBe(
        true,
      );
      expect(readFileSync(keyPath, "utf8") === secret).toBe(true);
    } finally {
      await provider.close();
    }
  },
);
