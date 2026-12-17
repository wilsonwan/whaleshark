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

test("local and cloud dictation through the socket leave audio in no file of the data folder, the home or the temporary folder, nor in the server's output, and the key only in its file", async () => {
  const temporary = join(root, "tmp");
  mkdirSync(temporary, { mode: 0o700 });
  placeTestModels(dataDir);
  const folders = [dataDir, home, temporary];
  const keyPath = join(dataDir, "dictation", "keys", "custom");
  const secret = randomBytes(32).toString("hex");
  const signature = randomBytes(4096);
  let status = 0;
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
    const ended = (dictation: string) =>
      connection.waitForEvent(
        (event) => event.name === "dictation.ended" && event.data.dictation === dictation,
        30_000,
      );
    const texts = (dictation: string) =>
      events.flatMap((event) =>
        event.name === "dictation.text" && event.data.dictation === dictation
          ? [event.data.text]
          : [],
      );

    await client.call("dictation.configure", { model: "live", device: "cpu" });
    const local = await client.call("dictation.begin", {});
    const long = speech(20_000);
    long.set(
      new Int16Array(signature.buffer.slice(signature.byteOffset, signature.byteOffset + 4096)),
      32_000,
    );
    const chunks: Promise<unknown>[] = [];
    for (let from = 0, seq = 0; from < long.length; from += 3200, seq++) {
      const pcm = base64(long.subarray(from, from + 3200));
      chunks.push(client.call("dictation.audio", { dictation: local.dictation, seq, pcm }));
    }
    await Promise.all(chunks);
    await client.call("dictation.finish", { dictation: local.dictation });
    await ended(local.dictation);
    expect(texts(local.dictation).length).toBeGreaterThan(0);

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
    const audio = speech(1000);
    Buffer.from(audio.buffer).set(signature, 8000);
    for (const [index, reply] of [500, 200].entries()) {
      status = reply;
      received = false;
      const from = events.length;
      const { dictation } = await client.call("dictation.begin", {});
      await connection.waitForEvent(
        (event) =>
          events.indexOf(event) >= from &&
          event.name === "dictation.changed" &&
          event.data.engine.state === "ready",
        30_000,
      );
      const before = folders.flatMap(filesUnder);
      await client.call("dictation.audio", { dictation, seq: 0, pcm: base64(audio) });
      await client.call("dictation.finish", { dictation });
      const end = await ended(dictation);
      expect(received).toBe(true);
      expect(provider.requests).toBe(index + 1);
      expect(during.length).toBe(0);
      expect(files.filter((path) => !before.includes(path)).length).toBe(0);
      expect(files.some((path) => path.includes(secret))).toBe(false);
      expect(end).toMatchObject({ data: { reason: reply === 200 ? "finished" : "failed" } });
      expect(texts(dictation)).toEqual(reply === 200 ? ["it works"] : []);
    }
    const output = Buffer.concat(replies);
    expect(output.includes(secret)).toBe(false);
    await stop(server);
    const logs = [server.stdout(), server.stderr(), output.toString()];
    expect(leaks(folders, logs, signature)).toEqual([]);
    expect(leaks(folders, logs, Buffer.from(secret)).every((path) => path === keyPath)).toBe(true);
    expect(readFileSync(keyPath, "utf8") === secret).toBe(true);
  } finally {
    await provider.close();
  }
});
