import { closeSync, readdirSync, openSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { errorCode, maxDataBytes, mediaPageBytes } from "@whaleshark/protocol";
import { beforeAll, expect, test } from "vite-plus/test";
import { testWave } from "./read-aloud/test-cloud-voice.ts";
import {
  connect,
  dataDir,
  folder,
  home,
  refusal,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

useSessionServers("all");
let client: ProtocolClient["client"];
let session: string;
beforeAll(async () => {
  await start();
  client = (await connect()).client;
  session = await startSession(await connect());
});

test("a second connection seeks past 4 GiB without reading the gap and cannot mix versions", async () => {
  const path = "large.mp4";
  const fd = openSync(join(folder, path), "w");
  const offset = 2 ** 32 + 17;
  try {
    writeSync(fd, Buffer.from("end"), 0, 3, offset);
  } finally {
    closeSync(fd);
  }
  const source = { session, path };
  const { version } = await client.call("files.read", { target: { session }, path });
  const params = { source, offset, length: mediaPageBytes, version };
  expect(await client.call("media.read", params)).toEqual({
    size: offset + 3,
    version,
    data: "ZW5k",
  });
  expect((await client.call("media.read", { ...params, offset: 0, length: 3 })).data).toBe("AAAA");
  expect((await client.call("media.read", { ...params, offset: offset + 3 })).data).toBe("");
  writeFileSync(join(folder, path), "new");
  expect((await refusal(client.call("media.read", params))).code).toBe(errorCode.changed);
});

test("the opened file must remain inside the session folder", async () => {
  writeFileSync(join(home, "away.mp3"), "outside");
  symlinkSync(join(home, "away.mp3"), join(folder, "link.mp3"));
  const source = { session, path: "link.mp3" };
  expect((await refusal(client.call("media.read", { source, offset: 0, length: 10 }))).code).toBe(
    errorCode.outsideFolder,
  );
});

test("a file attachment plays before and after sending and keeps its stored kind", async () => {
  const { attachment } = await client.upload({ name: "take.wav", bytes: Buffer.from("12345") });
  expect(attachment.kind).toBe("file");
  const params = { source: { attachment: attachment.id }, offset: 1, length: 2 };
  const page = await client.call("media.read", params);
  expect(page).toEqual({ version: attachment.id, size: 5, data: "MjM=" });
  await client.call("sessions.send", { session, text: "listen", attachments: [attachment.id] });
  expect(await client.call("media.read", { ...params, version: page.version })).toEqual(page);
  expect(
    (await refusal(client.call("media.read", { ...params, source: { attachment: "absent" } })))
      .code,
  ).toBe(errorCode.notFound);
});

test("recording uploads keep the duration of the sound", async () => {
  const bytes = testWave(new Int16Array(16_000), 16_000);
  const { attachment } = await client.upload({ name: "take.wav", bytes, audio: true });
  expect(attachment).toMatchObject({ kind: "audio", mediaType: "audio/wav", durationMs: 1000 });
});

test.each(["unreadable", "cancelled"])(
  "%s slices release all four upload slots and remove the partial files",
  async (reason) => {
    const uploader = (await connect()).client;
    for (let index = 0; index < 4; index++) {
      const controller = new AbortController();
      await expect(
        uploader.upload(
          {
            name: "lake.mp4",
            size: maxDataBytes + 1,
            read: async (offset, length) => {
              if (offset && reason === "cancelled") controller.abort(new Error("removed"));
              if (offset) throw new Error("unavailable");
              return new Uint8Array(length);
            },
          },
          { signal: controller.signal },
        ),
      ).rejects.toThrow(
        reason === "cancelled" ? "removed" : "The file could not be read. Attach it again.",
      );
    }
    await uploader.call("ping");
    expect(
      readdirSync(join(dataDir, "attachments")).filter((name) => name.endsWith(".part")),
    ).toEqual([]);
    const { attachment } = await uploader.upload({ name: "ok", bytes: Uint8Array.of(1) });
    expect(attachment.size).toBe(1);
  },
);

test("only the connection that started an upload can cancel it", async () => {
  const other = (await connect()).client;
  const pending = client.call("attachments.upload", { transfer: 12, name: "clip.wav", size: 1 });
  await client.call("ping");
  await other.call("attachments.cancelUpload", { transfer: 12 });
  client.sendData(12, Uint8Array.of(7));
  expect((await pending).attachment.name).toBe("clip.wav");
});
