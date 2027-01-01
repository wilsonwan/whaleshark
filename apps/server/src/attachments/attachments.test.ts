import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  agentCapabilitiesSchema,
  encodeDataFrame,
  type Attachment,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { Transfers } from "../connection.ts";
import { desktopPng } from "../devices/desktop-png.ts";
import { isStorageError } from "../database.ts";
import { systemFiles } from "../files-system.ts";
import { hasMkfifo, makeFifo, releasePipe } from "../files-test-support.ts";
import { MethodError } from "../method-error.ts";
import * as storedFiles from "../stored-files.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "../test-connection.ts";
import { TestClock, testAttachments } from "../test-sessions.ts";
import { withTimeout } from "../test-support.ts";
import {
  attachmentLimits,
  attachmentsFolderName,
  CopyError,
  type AttachmentLimits,
  type WriteBytes,
} from "./attachments.ts";
import { AttachmentStore, type AttachmentState } from "./store.ts";

const mebibyte = 1024 * 1024;
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const text = new TextEncoder().encode("Some notes, in plain text.\n");

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function dataFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "ws-att-"));
  folders.push(folder);
  return folder;
}

function connection() {
  const open = new Map<number, { ended: () => void; received?: (data: Uint8Array) => void }>();
  const transfers: Transfers = {
    open: (transfer, ended, received) => {
      if (open.has(transfer)) return false;
      open.set(transfer, received ? { ended, received } : { ended });
      return true;
    },
    close: (transfer) => {
      open.delete(transfer);
    },
    write: () => {},
    unsentBytes: () => 0,
  };
  return {
    transfers,
    open,
    send: (transfer: number, data: Uint8Array) => open.get(transfer)?.received?.(data),
    lose: () => {
      const ended = [...open.values()];
      open.clear();
      for (const transfer of ended) transfer.ended();
    },
  };
}

type Outcome = { result?: Result<"attachments.upload">; error?: unknown };

function setup(
  options: {
    limits?: Partial<AttachmentLimits>;
    write?: WriteBytes;
    open?: typeof systemFiles.open;
  } = {},
) {
  const dataDir = dataFolder();
  const db = memoryDatabase();
  const clock = new TestClock();
  const logs: string[] = [];
  const attachments = testAttachments(db, clock, {
    dataDir,
    log: (line) => logs.push(line),
    limits: { ...attachmentLimits, ...options.limits },
    ...(options.write && { write: options.write }),
    ...(options.open && { files: { ...systemFiles, open: options.open } }),
  });
  const store = new AttachmentStore(db);
  const folder = join(dataDir, attachmentsFolderName);
  const client = connection();
  const upload = (
    params: ParsedParams<"attachments.upload">,
    transfers: Transfers = client.transfers,
  ) => {
    const outcome: Outcome = {};
    const settled = attachments.upload(params, transfers).then(
      (result) => (outcome.result = result),
      (error: unknown) => (outcome.error = error),
    );
    return { outcome, settled };
  };
  const entries = () => {
    try {
      return readdirSync(folder).sort();
    } catch {
      return [];
    }
  };
  const row = (id: string, state: AttachmentState, size: number, since: number) => {
    store.insert({
      id,
      kind: "file",
      name: `${id}.txt`,
      size,
      mediaType: null,
      file: `${id}.txt`,
      since,
    });
    if (state === "sent") store.send([id], since);
    if (state === "queued") store.queue([id], "no-session", "no-entry", since);
  };
  return { db, clock, logs, attachments, store, folder, client, upload, entries, row, dataDir };
}

test("imported pictures respect image, message and count limits", () => {
  const pixel = desktopPng({ width: 1, height: 1, pixels: Uint8Array.of(0, 0, 255, 255) });
  const image = pixel.toString("base64");
  const large = Buffer.concat([pixel, pixel]).toString("base64");
  const { attachments } = setup({
    limits: { imageBytes: pixel.length, messageBytes: pixel.length },
  });
  expect(attachments.importImages([large, image + "!", image, image])).toMatchObject([
    { index: 2, attachment: { kind: "image", size: pixel.length } },
  ]);
  expect(setup().attachments.importImages(Array<string>(101).fill(image))).toHaveLength(100);
});

async function stored(outcome: Outcome, settled: Promise<unknown>): Promise<Attachment> {
  await settled;
  if (outcome.result === undefined) throw outcome.error;
  return outcome.result.attachment;
}

async function refused(settled: Promise<unknown>, outcome: Outcome): Promise<MethodError> {
  await settled;
  if (!(outcome.error instanceof MethodError))
    throw new Error(`expected a refusal, not ${String(outcome.error)}`);
  return outcome.error;
}

function refusedAtOnce(start: () => unknown): MethodError {
  try {
    start();
  } catch (error) {
    if (error instanceof MethodError) return error;
    throw error;
  }
  throw new Error("expected a refusal at once");
}

function recording(sampleBytes: number, byteRate = 32_000): Uint8Array {
  const bytes = new Uint8Array(44 + sampleBytes);
  const view = new DataView(bytes.buffer);
  const put = (at: number, value: string) => bytes.set(new TextEncoder().encode(value), at);
  put(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, byteRate / 2, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, "data");
  view.setUint32(40, sampleBytes, true);
  return bytes;
}

function serial(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

describe("an upload", () => {
  test("is stored with its kind from its bytes and its name for people, in a folder of mode 0700 and a file of mode 0600", async () => {
    const { upload, client, folder, logs } = setup();
    const image = upload({ name: "notes.txt", size: png.length + 3, transfer: 7 });
    client.send(7, png);
    client.send(7, Uint8Array.of(1, 2, 3));
    const attachment = await stored(image.outcome, image.settled);
    expect(attachment).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      kind: "image",
      name: "notes.txt",
      size: 15,
      mediaType: "image/png",
    });
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, attachment.id)).mode & 0o777).toBe(0o700);
    const file = join(folder, attachment.id, "notes.txt");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect([...readFileSync(file)]).toEqual([...png, 1, 2, 3]);
    expect(client.open.has(7)).toBe(false);
    expect(logs).toEqual([`Stored the attachment ${attachment.id}: image, 15 bytes`]);

    const named = upload({ name: "photo.png\n/../x", size: text.length, transfer: 8 });
    client.send(8, text);
    const file2 = await stored(named.outcome, named.settled);
    expect(file2).toMatchObject({ kind: "file", mediaType: null, name: "photo.png__.._x" });
    expect(readFileSync(join(folder, file2.id, "photo.png__.._x"), "utf8")).toBe(
      "Some notes, in plain text.\n",
    );
  });

  test("of 0 bytes is stored at once, with no data frame", async () => {
    const { upload, client, entries } = setup();
    const empty = upload({ name: "empty", size: 0, transfer: 1 });
    expect(await stored(empty.outcome, empty.settled)).toMatchObject({ kind: "file", size: 0 });
    expect(client.open.size).toBe(0);
    expect(entries()).toHaveLength(1);
  });

  test("that sends more bytes than it declared fails, leaves no file, and its later frames are skipped", async () => {
    const { upload, client, entries, logs } = setup();
    const over = upload({ name: "notes.txt", size: 1000, transfer: 3 });
    client.send(3, new Uint8Array(600));
    expect(entries()).toHaveLength(1);
    client.send(3, new Uint8Array(900));
    const error = await refused(over.settled, over.outcome);
    expect(error).toMatchObject({
      code: "invalid_params",
      message: "The upload sent more bytes than it declared",
    });
    expect(client.open.has(3)).toBe(false);
    client.send(3, new Uint8Array(10));
    expect(entries()).toEqual([]);
    expect(logs).toEqual([
      expect.stringMatching(
        /^The upload of attachment [0-9a-f-]{36} failed: it sent more bytes than it declared$/,
      ),
    ]);
  });

  test("of an image fails once its kind is known when it is over 10 MiB, and a file of that size is stored", async () => {
    const { upload, client, entries } = setup();
    const large = upload({ name: "large.png", size: 10 * mebibyte + 1, transfer: 1 });
    client.send(1, png);
    const error = await refused(large.settled, large.outcome);
    expect(error).toMatchObject({ code: "invalid_params", message: "An image is at most 10 MiB" });
    expect(entries()).toEqual([]);

    const most = upload({ name: "most.png", size: 10 * mebibyte, transfer: 2 });
    const body = new Uint8Array(10 * mebibyte);
    body.set(png);
    for (let offset = 0; offset < body.length; offset += mebibyte) {
      client.send(2, body.subarray(offset, offset + mebibyte));
    }
    expect(await stored(most.outcome, most.settled)).toMatchObject({
      kind: "image",
      size: 10 * mebibyte,
    });

    const notes = upload({ name: "notes.txt", size: 11 * mebibyte, transfer: 3 });
    for (let sent = 0; sent < 11; sent++) client.send(3, new Uint8Array(mebibyte).fill(0x61));
    expect(await stored(notes.outcome, notes.settled)).toMatchObject({
      kind: "file",
      size: 11 * mebibyte,
    });
  });

  test("of an image under 12 bytes is judged by what it holds", async () => {
    const { upload, client } = setup();
    const jpeg = upload({ name: "tiny", size: 4, transfer: 1 });
    client.send(1, Uint8Array.of(0xff, 0xd8, 0xff, 0xdb));
    expect(await stored(jpeg.outcome, jpeg.settled)).toMatchObject({ mediaType: "image/jpeg" });
  });

  test("whose transfer is open on the connection fails at once, and the open transfer goes on", () => {
    const { upload, client } = setup();
    const ended: number[] = [];
    client.transfers.open(9, () => ended.push(9));
    const error = refusedAtOnce(() => upload({ name: "x", size: 1, transfer: 9 }));
    expect(error).toMatchObject({
      code: "invalid_params",
      message: "This connection already has an open transfer numbered 9.",
    });
    expect(client.open.get(9)?.received).toBeUndefined();
    client.lose();
    expect(ended).toEqual([9]);
  });

  test("not done 10 minutes after its request fails with timed_out and leaves no file", async () => {
    const { upload, client, clock, entries } = setup();
    const slow = upload({ name: "slow.txt", size: 100, transfer: 1 });
    client.send(1, new Uint8Array(50));
    clock.advance(10 * minute - 1);
    await Promise.resolve();
    expect(slow.outcome).toEqual({});
    expect(entries()).toHaveLength(1);
    clock.advance(1);
    const error = await refused(slow.settled, slow.outcome);
    expect(error).toMatchObject({
      code: "timed_out",
      message: "The upload did not send all its bytes within 10 minutes",
    });
    expect(entries()).toEqual([]);
    expect(client.open.size).toBe(0);
  });

  test("whose connection is lost ends, leaves no file and frees its place", async () => {
    const { upload, client, entries, logs } = setup();
    const uploads = [1, 2, 3, 4].map((transfer) => upload({ name: "x", size: 10, transfer }));
    client.send(1, new Uint8Array(5));
    client.lose();
    await Promise.all(uploads.map(({ settled }) => settled));
    expect(entries()).toEqual([]);
    expect(logs.filter((line) => line.endsWith("failed: its connection closed"))).toHaveLength(4);
    const again = [1, 2, 3, 4].map((transfer) => upload({ name: "x", size: 1, transfer }));
    for (const transfer of [1, 2, 3, 4]) client.send(transfer, Uint8Array.of(1));
    for (const { outcome, settled } of again) await stored(outcome, settled);
  });

  test("a failure to create the partial file refuses the upload and frees the transfer", () => {
    const { upload, client, entries } = setup();
    const create = vi.spyOn(storedFiles, "createPartial").mockImplementationOnce(() => {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    });
    try {
      const error = refusedAtOnce(() => upload({ name: "x", size: 1, transfer: 1 }));
      expect(error.code).toBe("storage_full");
      expect(client.open.size).toBe(0);
      expect(entries()).toEqual([]);
    } finally {
      create.mockRestore();
    }
  });

  test("that the disk cannot take fails with storage_full, or internal for another error, and leaves no file", async () => {
    let failing = "ENOSPC";
    const write: WriteBytes = (fd, bytes) => {
      const error = Object.assign(new Error("write failed"), { code: failing });
      if (bytes.length > 100) throw error;
      return writeSync(fd, bytes);
    };
    const { upload, client, entries } = setup({ write });
    const full = upload({ name: "big.txt", size: 1000, transfer: 1 });
    client.send(1, new Uint8Array(50));
    client.send(1, new Uint8Array(500));
    expect(await refused(full.settled, full.outcome)).toMatchObject({
      code: "storage_full",
      message: "The disk is full, so the attachment could not be stored",
    });
    failing = "EIO";
    const broken = upload({ name: "big.txt", size: 1000, transfer: 2 });
    client.send(2, new Uint8Array(500));
    expect(await refused(broken.settled, broken.outcome)).toMatchObject({
      code: "internal",
      message: "The attachment could not be written",
    });
    expect(entries()).toEqual([]);
  });
});

describe("a recording", () => {
  test("is a WAV upload asked for as audio, with its length; the same WAV without the ask is a file", async () => {
    const { upload, client, attachments, folder } = setup();
    const wav = recording(80_000);
    const asked = upload({ name: "note.wav", size: wav.length, transfer: 1, audio: true });
    client.send(1, wav);
    const audio = await stored(asked.outcome, asked.settled);
    expect(audio).toMatchObject({
      kind: "audio",
      mediaType: "audio/wav",
      size: wav.length,
      durationMs: 2500,
    });
    expect(Buffer.from(attachments.read(audio.id).data, "base64")).toEqual(Buffer.from(wav));
    expect(attachments.read(audio.id).mediaType).toBe("audio/wav");

    writeFileSync(join(folder, audio.id, "note.wav"), "");
    await expect(attachments.readPart(audio.id, 0, 10)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(() => attachments.read(audio.id)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    const plain = upload({ name: "note.wav", size: wav.length, transfer: 2 });
    client.send(2, wav);
    const file = await stored(plain.outcome, plain.settled);
    expect(file).toMatchObject({ kind: "file", mediaType: null });
    expect(file).not.toHaveProperty("durationMs");
    expect(() => attachments.read(file.id)).toThrow(expect.objectContaining({ code: "not_found" }));
  });

  test("is refused when it is not a WAV, or is over 5 MiB, and leaves no file", async () => {
    const { upload, client, entries } = setup();
    const notes = upload({ name: "notes.wav", size: png.length, transfer: 1, audio: true });
    client.send(1, png);
    expect(await refused(notes.settled, notes.outcome)).toMatchObject({
      code: "invalid_params",
      message: "A recording is a WAV file with its format and its sound in its first 4 KiB",
    });
    const error = refusedAtOnce(() =>
      upload({ name: "long.wav", size: 5 * mebibyte + 1, transfer: 2, audio: true }),
    );
    expect(error).toMatchObject({
      code: "invalid_params",
      message: "A recording is at most 5 MiB",
    });
    expect(entries()).toEqual([]);
  });

  test("goes only to an agent that takes recordings, and keeps its length when it is checked", async () => {
    const { upload, client, attachments } = setup();
    const wav = recording(16_000);
    const sent = upload({ name: "note.wav", size: wav.length, transfer: 1, audio: true });
    client.send(1, wav);
    const audio = await stored(sent.outcome, sent.settled);
    const takes = agentCapabilitiesSchema.parse({ steer: false, files: true, images: true });
    expect(() => attachments.check([audio.id], "plain", takes)).toThrow(/does not take recordings/);
    expect(attachments.check([audio.id], "hearing", { ...takes, audio: true })).toMatchObject([
      { id: audio.id, kind: "audio", durationMs: 500 },
    ]);
  });
});

describe("the limits on open uploads", () => {
  test("a connection holds at most 4 at once", async () => {
    const { upload, client } = setup();
    const four = [1, 2, 3, 4].map((transfer) => upload({ name: "x", size: 1, transfer }));
    const error = refusedAtOnce(() => upload({ name: "x", size: 1, transfer: 5 }));
    expect(error).toMatchObject({
      code: "too_many_uploads",
      message:
        "This connection is at its limit of 4 uploads. Wait for one to finish, then try again.",
    });
    expect(client.open.has(5)).toBe(false);
    upload({ name: "x", size: 1, transfer: 1 }, connection().transfers);
    client.send(1, Uint8Array.of(1));
    await stored(four[0]!.outcome, four[0]!.settled);
    upload({ name: "x", size: 1, transfer: 5 });
    expect(client.open.has(5)).toBe(true);
  });

  test("the server holds at most 16 at once", () => {
    const { upload } = setup();
    const connections = [0, 1, 2, 3].map(() => connection());
    for (const each of connections) {
      for (const transfer of [1, 2, 3, 4]) upload({ name: "x", size: 1, transfer }, each.transfers);
    }
    const error = refusedAtOnce(() =>
      upload({ name: "x", size: 1, transfer: 1 }, connection().transfers),
    );
    expect(error).toMatchObject({
      code: "too_many_uploads",
      message: "The server already has 16 uploads open, its most",
    });
    connections[0]!.lose();
    upload({ name: "x", size: 1, transfer: 1 }, connection().transfers);
  });
});

describe("making room", () => {
  const store = 2 * 1024 * mebibyte;

  test("a read-only database while making room escalates the storage error through the connection", () => {
    const { db, row, attachments, entries } = setup({ limits: { storeBytes: 1 } });
    row(serial(1), "sent", 1, 1);
    db.exec("PRAGMA query_only = ON");
    const errors: unknown[] = [];
    const { hello, request, logs, sent, connection } = setupConnection({
      handlers: {
        ...setupHandlers(),
        "attachments.upload": (params, call) => attachments.upload(params, call.transfers),
      },
      escalate: (error) => errors.push(error),
    });
    hello();
    request(1, "attachments.upload", { name: "x", size: 1, transfer: 1 });
    expect(errors).toHaveLength(1);
    expect(isStorageError(errors[0])).toBe(true);
    expect(logs).toContain("The method attachments.upload failed");
    expect(sent.at(-1)).toMatchObject({ id: 1, error: { code: "internal" } });
    expect(entries()).toEqual([]);
    db.exec("PRAGMA query_only = OFF");
    request(2, "attachments.upload", { name: "x", size: 1, transfer: 1 });
    expect(entries()).toHaveLength(1);
    connection.closed();
  });

  test("an upload that fits the 2 GiB with what is stored and what is uploading removes nothing", () => {
    const { upload, row, store: rows } = setup();
    row(serial(1), "sent", store - 30 * mebibyte, 1);
    upload({ name: "x", size: 10 * mebibyte, transfer: 1 });
    upload({ name: "x", size: 20 * mebibyte, transfer: 2 });
    expect(rows.get(serial(1))).toBeDefined();
  });

  test("removes the oldest sent attachments first until the upload fits, and their rows only", () => {
    const { upload, row, store: rows, logs } = setup();
    row(serial(1), "sent", 10 * mebibyte, 300);
    row(serial(2), "sent", 10 * mebibyte, 100);
    row(serial(3), "sent", 10 * mebibyte, 200);
    row(serial(4), "pending", store - 30 * mebibyte, 50);
    upload({ name: "x", size: 20 * mebibyte, transfer: 1 });
    expect([1, 2, 3, 4].map((index) => rows.get(serial(index)) !== undefined)).toEqual([
      true,
      false,
      false,
      true,
    ]);
    expect(logs).toEqual(["Removed 2 sent attachments to make room for an upload"]);
  });

  test("counts the declared size of uploads in progress", () => {
    const { upload, row } = setup();
    row(serial(1), "pending", store - 30 * mebibyte, 1);
    upload({ name: "x", size: 20 * mebibyte, transfer: 1 });
    expect(
      refusedAtOnce(() => upload({ name: "x", size: 10 * mebibyte + 1, transfer: 2 })).code,
    ).toBe("storage_full");
  });

  test("never removes a pending, queued or held sent attachment, and fails with storage_full removing nothing", () => {
    const { upload, row, store: rows, attachments, client } = setup();
    row(serial(1), "pending", store / 2, 1);
    row(serial(2), "queued", store / 2 - 20 * mebibyte, 2);
    row(serial(3), "sent", 10 * mebibyte, 3);
    row(serial(4), "sent", 10 * mebibyte, 4);
    attachments.hold({}, [serial(3)]);
    const error = refusedAtOnce(() => upload({ name: "x", size: 20 * mebibyte, transfer: 1 }));
    expect(error).toMatchObject({
      code: "storage_full",
      message:
        "Attachments would take more than 2 GiB on this connection, and none can be removed to make room",
    });
    expect([1, 2, 3, 4].every((index) => rows.get(serial(index)) !== undefined)).toBe(true);
    expect(client.open.size).toBe(0);
    upload({ name: "x", size: 10 * mebibyte, transfer: 1 });
    expect(rows.get(serial(4))).toBeUndefined();
    expect(rows.get(serial(3))).toBeDefined();
  });
});

describe("pruning", () => {
  test("removes pending attachments past an hour and sent ones past 30 days, at start and every hour after", async () => {
    const { attachments, upload, client, clock, store, folder, logs } = setup();
    const first = upload({ name: "a.txt", size: 1, transfer: 1 });
    client.send(1, Uint8Array.of(1));
    const pending = await stored(first.outcome, first.settled);
    const second = upload({ name: "b.txt", size: 1, transfer: 2 });
    client.send(2, Uint8Array.of(2));
    const sent = await stored(second.outcome, second.settled);
    store.send([sent.id], clock.now());
    logs.length = 0;
    clock.advance(1);
    attachments.start();
    expect(store.get(pending.id)).toBeDefined();
    clock.advance(hour - 1);
    expect(store.get(pending.id)).toBeDefined();
    clock.advance(1);
    expect(store.get(pending.id)).toBeUndefined();
    expect(readdirSync(folder)).toEqual([sent.id]);
    expect(logs).toEqual([
      "Pruned the attachments: 1 pending past an hour, 0 sent past 30 days, 0 of queue entries that are gone, 0 whose file was gone, 0 folders and 0 partial uploads that no attachment names",
    ]);
    clock.advance(30 * day - hour - 1);
    expect(store.get(sent.id)).toBeDefined();
    clock.advance(1);
    expect(store.get(sent.id)).toBeUndefined();
    expect(readdirSync(folder)).toEqual([]);
    attachments.stop();
  });

  test("keeps a sent attachment a running turn holds, until it lets go", () => {
    const { attachments, row, clock, store, folder } = setup();
    row(serial(1), "sent", 1, clock.now());
    mkdirSync(join(folder, serial(1)), { recursive: true });
    writeFileSync(join(folder, serial(1), `${serial(1)}.txt`), "x");
    const turn = {};
    attachments.hold(turn, [serial(1)]);
    clock.advance(31 * day);
    attachments.prune();
    expect(store.get(serial(1))).toBeDefined();
    attachments.release(turn);
    attachments.prune();
    expect(store.get(serial(1))).toBeUndefined();
  });

  test("gives up only a pending attachment that nobody else holds", () => {
    const { attachments, row, store } = setup();
    for (const [index, state] of (["pending", "sent", "queued"] as const).entries())
      row(serial(index), state, 1, 1);
    const owner = {};
    const turn = {};
    attachments.hold(owner, [serial(0)]);
    attachments.hold(turn, [serial(0)]);
    expect(attachments.takeOver(serial(0), owner)).toBe(false);
    attachments.release(turn);
    expect([0, 1, 2, 3].map((index) => attachments.takeOver(serial(index), owner))).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(store.all().map(({ state }) => state)).toEqual(["sent", "queued"]);
  });

  test("removes queued attachments whose queue entry is gone, rows whose file is gone, and files of its naming that no row names", async () => {
    const { attachments, upload, client, store, folder, row, db } = setup();
    const uploaded = async (name: string, transfer: number) => {
      const started = upload({ name, size: 1, transfer });
      client.send(transfer, Uint8Array.of(1));
      return stored(started.outcome, started.settled);
    };
    const kept = await uploaded("kept.txt", 1);
    const waiting = await uploaded("waiting.txt", 2);
    const gone = await uploaded("gone.txt", 3);
    rmSync(join(folder, gone.id), { recursive: true });
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('p', 'p', '/p')").run();
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES ('s', 'p', 'fake', '', 'idle', 0, 0, 0)",
    ).run();
    db.prepare(
      "INSERT INTO queue_entries (session_id, id, position, kind, text, at) VALUES ('s', 'e', 1, 'follow-up', 'x', 0)",
    ).run();
    store.queue([waiting.id], "s", "e", 0);
    row(serial(1), "queued", 1, 0);
    mkdirSync(join(folder, serial(1)));
    writeFileSync(join(folder, serial(1), `${serial(1)}.txt`), "x");
    mkdirSync(join(folder, serial(2)));
    mkdirSync(join(folder, "notes"));
    writeFileSync(join(folder, `${serial(3)}.part`), "partial");
    writeFileSync(join(folder, "readme.part"), "not ours");
    const running = upload({ name: "running.txt", size: 2, transfer: 4 });
    client.send(4, Uint8Array.of(1));
    const before = readdirSync(folder).filter((entry) => entry.endsWith(".part"));
    attachments.prune();
    expect(store.get(kept.id)).toBeDefined();
    expect(store.get(waiting.id)).toMatchObject({ state: "queued" });
    expect(store.get(gone.id)).toBeUndefined();
    expect(store.get(serial(1))).toBeUndefined();
    const runningPartial = before.find(
      (entry) => entry !== `${serial(3)}.part` && entry !== "readme.part",
    );
    const byName = (a: string, b: string) => a.localeCompare(b);
    expect(readdirSync(folder).sort(byName)).toEqual(
      [kept.id, waiting.id, "notes", "readme.part", runningPartial ?? ""].sort(byName),
    );
    client.send(4, Uint8Array.of(2));
    await stored(running.outcome, running.settled);
  });
});

describe("the server's memory for an upload", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as (options: object) => void;
  const buffers = () => {
    // Only a last-resort collection frees dead array buffers before it returns.
    collect({ type: "major", execution: "sync", flavor: "last-resort" });
    return process.memoryUsage().arrayBuffers;
  };

  test("a 20 MiB upload in 1 MiB frames holds under 3 MiB of buffers while each frame is written: the frame as it arrived and as it was read, and nothing of earlier frames", async () => {
    const bound = 3 * mebibyte;
    let before = 0;
    let peak = 0;
    const attachments = testAttachments(memoryDatabase(), new TestClock(), {
      dataDir: dataFolder(),
      write: (fd, bytes) => {
        const written = writeSync(fd, bytes);
        peak = Math.max(peak, buffers() - before);
        return written;
      },
    });
    const { connection, hello, request, sent } = setupConnection({
      handlers: {
        ...setupHandlers(),
        "attachments.upload": (params, call) => attachments.upload(params, call.transfers),
      },
    });
    const frame = (fill: number) => encodeDataFrame(1, new Uint8Array(mebibyte).fill(fill));
    hello();
    before = buffers();
    request(1, "attachments.upload", { name: "large.bin", size: 20 * mebibyte, transfer: 1 });
    for (let sent = 0; sent < 20; sent++) connection.receive(frame(sent));
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({
        type: "reply",
        id: 1,
        result: { attachment: { kind: "file", size: 20 * mebibyte } },
      }),
    );
    expect(peak).toBeGreaterThan(2 * mebibyte);
    expect(peak).toBeLessThan(bound);
  });
});

function copies(options?: Parameters<typeof setup>[0]) {
  const h = setup(options);
  const root = dataFolder();
  const controller = new AbortController();
  const args = {
    signal: controller.signal,
    deadline: h.clock.now() + minute,
    scrub: (text: string) => text,
    check: () => {},
  };
  const file = (name: string, bytes: Uint8Array | string = text) => {
    const path = join(root, name);
    writeFileSync(path, bytes);
    return path;
  };
  const clean = () => {
    expect(h.entries()).toEqual([]);
    expect(h.store.all()).toEqual([]);
    expect(h.clock.pending).toBe(0);
  };
  return { ...h, root, controller, args, file, clean };
}

describe("attachments copied on the machine", () => {
  test("stores ordered, named, pending copies and discards only unused ones", async () => {
    const h = copies();
    const path = h.file("notes\nlabel", png);
    const link = join(h.root, "report.jpg");
    symlinkSync(h.file("source"), link);
    const stored = await h.attachments.copy([path, link, h.file("empty", "")], {
      ...h.args,
      scrub: (name) => name.replace("notes_label", "𠮷".repeat(300)),
    });
    expect(stored).toMatchObject([
      { kind: "image", name: "𠮷".repeat(254) + "…", size: png.length, mediaType: "image/png" },
      { kind: "file", name: "report.jpg", size: text.length },
      { kind: "file", name: "empty", size: 0 },
    ]);
    const ids = stored.map(({ id }) => id);
    const rows = h.store.all();
    expect(rows.map(({ id }) => id)).toEqual(ids);
    expect(rows.every(({ state }) => state === "pending")).toBe(true);
    for (const [index, { path }] of h.attachments.handed(rows).entries()) {
      expect(path.startsWith(h.folder + "/")).toBe(true);
      expect(readFileSync(path)).toEqual(Buffer.from([png, text, []][index]!));
    }
    h.attachments.send([ids[0]!], h.clock.now());
    h.attachments.discard(ids);
    expect(h.entries()).toEqual([ids[0]]);
    expect(h.store.all()).toMatchObject([{ id: ids[0], state: "sent" }]);
  });

  test("rejects private data even through links or a change at open, except the caller's own worktree", async () => {
    let swapped: string | undefined;
    const h = copies({ open: (path) => systemFiles.open(swapped ? Buffer.from(swapped) : path) });
    const tree = join(h.dataDir, "tree");
    mkdirSync(tree);
    const path = join(tree, "own");
    const hidden = join(h.dataDir, "private");
    writeFileSync(path, text);
    writeFileSync(hidden, text);
    const link = join(tree, "alias");
    symlinkSync(hidden, link);
    const own = { ...h.args, worktree: tree };
    for (const [source, options] of [
      [path, h.args],
      [link, own],
      [hidden, { ...own, worktree: h.dataDir }],
      [hidden, { ...own, worktree: h.root }],
    ] as const) {
      await expect(h.attachments.copy([source], options)).rejects.toMatchObject({
        code: "invalid_input",
        message: expect.stringContaining("private"),
      });
    }
    swapped = hidden;
    await expect(h.attachments.copy([path], own)).rejects.toMatchObject({ code: "invalid_input" });
    h.clean();
    swapped = undefined;
    expect(await h.attachments.copy([path], own)).toMatchObject([{ name: "own" }]);
  });

  test("gives the position and reason without leaking the path and removes the first copy", async () => {
    const h = copies();
    const good = h.file("ok");
    const bad = h.file("forbidden");
    for (const [path, reason] of [
      ["relative", "absolute"],
      ["/nul\0", "NUL"],
      ["/" + "𠮷".repeat(1024), "4096"],
      [join(h.root, "missing"), "read"],
      [h.root, "regular"],
      [bad, "sensitive"],
    ] as const) {
      const result = h.attachments.copy([good, path], {
        ...h.args,
        scrub: (value) => value.replace("forbidden", "[secret]"),
      });
      await expect(result).rejects.toBeInstanceOf(CopyError);
      await expect(result).rejects.toMatchObject({
        code: "invalid_input",
        message: expect.stringMatching(new RegExp("Attachment 2.*" + reason)),
      });
      await expect(result).rejects.not.toThrow(path);
      h.clean();
    }
    expect(h.logs.join(" ")).not.toContain(h.root);
    expect(h.logs.join(" ")).not.toContain("forbidden");
  });

  test.skipIf(!hasMkfifo)("refuses a named pipe without waiting for a writer", async () => {
    const h = copies();
    const pipe = join(h.root, "pipe");
    makeFifo(pipe);
    try {
      await expect(
        withTimeout(h.attachments.copy([pipe], h.args), 3000, "copying a pipe"),
      ).rejects.toMatchObject({
        code: "invalid_input",
        message: expect.stringContaining("regular"),
      });
      h.clean();
    } finally {
      releasePipe(pipe);
    }
  });

  test("checks file, image and combined sizes, refusing growth after at most one extra byte", async () => {
    let grow = false;
    let bytes = 0;
    const h = copies({
      limits: { imageBytes: 12, fileBytes: 20, messageBytes: 24 },
      open: async (path) => {
        const file = await systemFiles.open(path);
        return {
          ...file,
          read: async (...args) => {
            if (grow) appendFileSync(path, "0123456789");
            const read = await file.read(...args);
            bytes += read;
            return read;
          },
        };
      },
    });
    const file = h.file("file", "x".repeat(20));
    const image = h.file("image", png);
    for (const [paths, limit] of [
      [[h.file("large", "x".repeat(21))], 20],
      [[h.file("large-image", Buffer.concat([png, png]).subarray(0, 13))], 12],
      [[image, h.file("second", "x".repeat(13))], 24],
    ] as const) {
      bytes = 0;
      await expect(h.attachments.copy([...paths], h.args)).rejects.toMatchObject({
        code: "invalid_input",
        message: expect.stringContaining(String(limit) + " bytes"),
      });
      expect(bytes).toBeLessThanOrEqual(limit + 1);
      h.clean();
    }
    grow = true;
    bytes = 0;
    await expect(h.attachments.copy([file], h.args)).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("changed"),
    });
    expect(bytes).toBeLessThanOrEqual(21);
    h.clean();
    grow = false;
    expect(await h.attachments.copy([image, image], h.args)).toHaveLength(2);
  });

  test.each(["timeout", "abort"])(
    "releases the partial file, earlier copies and slots on %s during a read",
    async (reason) => {
      let reading!: () => void;
      const reached = new Promise<void>((resolve) => {
        reading = resolve;
      });
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const closed = vi.fn();
      let opens = 0;
      const h = copies({
        limits: { serverUploads: 1, storeBytes: 128 },
        open: async (path) => {
          const file = await systemFiles.open(path);
          if (++opens !== 2) return file;
          return {
            ...file,
            read: async (...args) => {
              if (args[3] > 0) {
                reading();
                await hold;
                return 0;
              }
              return file.read(...args);
            },
            close: () => {
              closed();
              return file.close();
            },
          };
        },
      });
      const source = h.file("source");
      const result = h.attachments.copy([source, source], h.args);
      try {
        await withTimeout(reached, 3000, "copying the second file");
        h.attachments.prune();
        expect(h.entries()).toHaveLength(2);
        expect(() => h.upload({ name: "client", size: 0, transfer: 1 })).toThrow(/1 upload/);
        h.clock.advance(minute - 1);
        expect(h.entries()).toHaveLength(2);
        if (reason === "timeout") h.clock.advance(1);
        else h.controller.abort();
        await expect(result).rejects.toMatchObject({
          code: reason === "timeout" ? "timed_out" : "cancelled",
        });
        expect(closed).toHaveBeenCalledOnce();
        h.clean();
        const upload = h.upload({ name: "client", size: 128, transfer: 2 });
        h.client.send(2, new Uint8Array(128));
        expect(await stored(upload.outcome, upload.settled)).toMatchObject({ size: 128 });
      } finally {
        release();
      }
    },
  );

  test("reserves bytes together with uploads in both directions and makes room from sent files", async () => {
    let blocked: MethodError | undefined;
    const h = copies({
      limits: { serverUploads: 2, storeBytes: 8 },
      write: (fd, bytes) => {
        blocked = refusedAtOnce(() => h.upload({ name: "other", size: 5, transfer: 4 }));
        return writeSync(fd, bytes);
      },
    });
    const source = h.file("a", "1234");
    const pending = h.upload({ name: "client", size: 4, transfer: 1 });
    const second = h.upload({ name: "client", size: 1, transfer: 2 });
    await expect(h.attachments.copy([source], h.args)).rejects.toMatchObject({
      code: "too_many_uploads",
      message: expect.stringContaining("2"),
    });
    h.client.send(2, Uint8Array.of(1));
    const one = await stored(second.outcome, second.settled);
    await expect(h.attachments.copy([source], h.args)).rejects.toMatchObject({
      code: "storage_full",
      message: expect.stringContaining("8 bytes"),
    });
    h.client.send(1, new Uint8Array(4));
    const four = await stored(pending.outcome, pending.settled);
    h.attachments.send([four.id], h.clock.now());
    const [copy] = await h.attachments.copy([source], h.args);
    expect(blocked?.code).toBe("storage_full");
    expect(h.entries()).toEqual([copy!.id, one.id].sort());
  });

  test("the second file inherits the deadline and a handle opened too late closes without a read", async () => {
    let release!: () => void;
    let opened!: () => void;
    let closed!: () => void;
    const ready = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const done = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const stat = vi.fn();
    let first = true;
    const h = copies({
      open: async (path) => {
        const file = await systemFiles.open(path);
        if (first) {
          first = false;
          h.clock.advance(minute - 1);
          return file;
        }
        opened();
        await wait;
        return {
          ...file,
          stat,
          close: async () => {
            await file.close();
            closed();
          },
        };
      },
    });
    const source = h.file("source");
    const result = h.attachments.copy([source, source], h.args);
    try {
      await withTimeout(ready, 3000, "opening the second file");
      expect(h.store.all()).toHaveLength(1);
      h.clock.advance(1);
      await expect(result).rejects.toMatchObject({
        code: "timed_out",
        message: expect.stringContaining("60 seconds"),
      });
      h.clean();
    } finally {
      release();
    }
    await withTimeout(done, 3000, "closing the late file");
    expect(stat).not.toHaveBeenCalled();
    h.clean();
  });

  test("rechecks permission after reads, before writing or making room", async () => {
    let allowed = true;
    const write = vi.fn<WriteBytes>(writeSync);
    const h = copies({
      limits: { storeBytes: text.length },
      write,
      open: async (path) => {
        const file = await systemFiles.open(path);
        return {
          ...file,
          read: async (...args) => {
            allowed = false;
            return file.read(...args);
          },
        };
      },
    });
    h.row(serial(1), "sent", 1, 0);
    const result = h.attachments.copy([h.file("source")], {
      ...h.args,
      check: () => {
        if (!allowed) throw new MethodError("not_allowed", "The mode changed");
      },
    });
    await expect(result).rejects.toMatchObject({ code: "not_allowed" });
    expect(h.store.get(serial(1))).toBeDefined();
    expect(write).not.toHaveBeenCalled();
    expect(h.entries()).toEqual([]);
  });

  test("short reads keep their order and a failure leaves no copies or errors from the source", async () => {
    let failure = "read";
    const h = copies({
      open: async (path) => {
        const file = await systemFiles.open(path);
        return {
          ...file,
          read: async (buffer, offset, length, position) => {
            if (failure === "read" && position > 12) throw new Error(path.toString());
            return file.read(buffer, offset, Math.min(length, 3), position);
          },
        };
      },
      write: (fd, bytes) => {
        if (failure === "write") throw Object.assign(new Error("confidential"), { code: "ENOSPC" });
        return writeSync(fd, bytes);
      },
    });
    const bytes = Buffer.concat([png, text]);
    const path = h.file("image", bytes);
    await expect(h.attachments.copy([path], h.args)).rejects.toMatchObject({
      code: "invalid_input",
      message: "Attachment 1 could not be read",
    });
    h.clean();
    failure = "write";
    await expect(h.attachments.copy([path], h.args)).rejects.toMatchObject({
      code: "storage_full",
      message: expect.not.stringContaining("confidential"),
    });
    h.clean();
    failure = "";
    expect(await h.attachments.copy([path], h.args)).toMatchObject([
      { kind: "image", size: bytes.length },
    ]);
    expect(readFileSync(h.attachments.handed(h.store.all())[0]!.path)).toEqual(bytes);
  });
});

const synced = vi.hoisted(() => new Array<number>());
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    fsyncSync(fd: number) {
      fs.fsyncSync(fd);
      synced.push(fs.fstatSync(fd).ino);
    },
  };
});

test("an upload waits for its bytes and both folders before reporting success", async () => {
  const { upload, client, folder, dataDir } = setup();
  const sent = upload({ name: "file.txt", size: text.length, transfer: 1 });
  synced.length = 0;
  client.send(1, text);
  const attachment = await stored(sent.outcome, sent.settled);
  const own = join(folder, attachment.id);
  expect(synced).toEqual(
    [join(own, attachment.name), own, folder, dataDir].map((path) => statSync(path).ino),
  );
});
