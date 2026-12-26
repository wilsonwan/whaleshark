import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { CallError, ClientConnection, maxUploadTransfer, maxUploadUnsentBytes } from "./client.ts";
import { maxDataBytes, preamble } from "./frame.ts";
import { encodeMessage, type Hello, type Message } from "./messages.ts";
import { MessageReader } from "./reader.ts";
import { Random, concat } from "./test-random.ts";

const serverHello: Hello = {
  type: "hello",
  protocol: 1,
  features: [],
  app: { name: "fake-server", version: "9.9.9" },
};

const attachment = { id: "a1", kind: "file", name: "n.bin", size: 0, mediaType: null };
const mebibyte = 1024 * 1024;

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Step =
  | { kind: "request"; method: string; params: unknown; id: number }
  | { kind: "frame"; transfer: number; data: Uint8Array };

function fakeServer({ withUnsent = true } = {}) {
  const steps: Step[] = [];
  let written = 0;
  let sent = 0;
  let closed = 0;
  let unsentOverride: number | undefined;
  const reader = new MessageReader({
    onData: (transfer, data) => steps.push({ kind: "frame", transfer, data: data.slice() }),
  });
  const client = new ClientConnection({
    app: { name: "test-client", version: "1.0.0" },
    write(bytes) {
      written += bytes.length;
      reader.push(bytes);
      for (let result = reader.next(); result; result = reader.next()) {
        if (result.kind !== "message") throw new Error(`The client broke the stream`);
        const { message } = result;
        if (message.type === "hello") reader.helloAccepted();
        if (message.type === "request") {
          steps.push({
            kind: "request",
            method: message.method,
            params: message.params,
            id: message.id,
          });
        }
      }
    },
    close: () => closed++,
    ...(withUnsent ? { unsentBytes: () => unsentOverride ?? written - sent } : {}),
  });
  client.open();
  client.receive(concat(preamble, encodeMessage(serverHello)));
  return {
    client,
    steps,
    frames: () => steps.filter((step) => step.kind === "frame"),
    requests: () => steps.filter((step) => step.kind === "request"),
    send: (...messages: Message[]) =>
      client.receive(concat(...messages.map((message) => encodeMessage(message)))),
    carrierSendsEverything() {
      sent = written;
      client.drained();
    },
    setUnsent(bytes: number | undefined) {
      unsentOverride = bytes;
    },
    carrierSendsNothing() {
      sent = written;
    },
    closed: () => closed,
  };
}

const bytesOf = (length: number) => new Random(7).bytes(length);

afterEach(() => vi.restoreAllMocks());

describe("upload", () => {
  test("sends one request, then the bytes in frames of at most 1 MiB, and resolves with the reply", async () => {
    const fake = fakeServer();
    const bytes = bytesOf(2 * mebibyte + 1000);
    const upload = fake.client.upload({ name: "build.log", bytes });
    await vi.waitFor(() => expect(fake.frames()).toHaveLength(3));
    const [request, ...frames] = fake.steps;
    expect(request).toMatchObject({
      kind: "request",
      method: "attachments.upload",
      params: { name: "build.log", size: bytes.length, transfer: expect.any(Number) as number },
    });
    const { transfer } = (request as { params: { transfer: number } }).params;
    expect(transfer).toBeGreaterThanOrEqual(1);
    expect(transfer).toBeLessThanOrEqual(maxUploadTransfer);
    expect(frames.map((step) => (step as { transfer: number }).transfer)).toEqual([
      transfer,
      transfer,
      transfer,
    ]);
    const sizes = frames.map((step) => (step as { data: Uint8Array }).data.length);
    expect(sizes).toEqual([maxDataBytes, maxDataBytes, 1000]);
    expect(concat(...frames.map((step) => (step as { data: Uint8Array }).data))).toEqual(bytes);
    fake.send({ type: "reply", id: (request as { id: number }).id, result: { attachment } });
    expect(await upload).toEqual({ attachment });
  });

  test("a file of 0 bytes is a request with no frame", async () => {
    const fake = fakeServer();
    const upload = fake.client.upload({ name: "empty", bytes: new Uint8Array(0) });
    await flush();
    expect(fake.steps).toHaveLength(1);
    expect(fake.steps[0]).toMatchObject({ params: { name: "empty", size: 0 } });
    fake.send({ type: "reply", id: (fake.steps[0] as { id: number }).id, result: { attachment } });
    await upload;
    expect(fake.frames()).toHaveLength(0);
  });

  test("writes no frame while 4 MiB or more is unsent, and goes on when drained", async () => {
    const fake = fakeServer();
    const bytes = bytesOf(10 * mebibyte);
    const upload = fake.client.upload({ name: "big", bytes });
    expect(maxUploadUnsentBytes).toBe(4 * mebibyte);
    expect(fake.frames()).toHaveLength(4);
    await flush();
    expect(fake.frames()).toHaveLength(4);
    fake.carrierSendsNothing();
    await flush();
    expect(fake.frames()).toHaveLength(4);
    fake.carrierSendsEverything();
    await vi.waitFor(() => expect(fake.frames()).toHaveLength(8));
    fake.carrierSendsEverything();
    await vi.waitFor(() => expect(fake.frames()).toHaveLength(10));
    expect(concat(...fake.frames().map((step) => (step as { data: Uint8Array }).data))).toEqual(
      bytes,
    );
    fake.send({ type: "reply", id: fake.requests()[0]!.id, result: { attachment } });
    await expect(upload).resolves.toEqual({ attachment });
  });

  test("a frame is written at 4 MiB less one unsent byte, and not at 4 MiB", async () => {
    const fake = fakeServer();
    fake.setUnsent(maxUploadUnsentBytes);
    const upload = fake.client.upload({ name: "a", bytes: bytesOf(10) });
    fake.client.drained();
    await flush();
    expect(fake.frames()).toHaveLength(0);
    fake.setUnsent(maxUploadUnsentBytes - 1);
    fake.client.drained();
    await vi.waitFor(() => expect(fake.frames()).toHaveLength(1));
    fake.send({ type: "reply", id: fake.requests()[0]!.id, result: { attachment } });
    await expect(upload).resolves.toEqual({ attachment });
  });

  test("a transfer number is chosen from 1 to 2,147,483,647, and is free among the open uploads", async () => {
    const queue = [0, 0, 0.5, 0.999_999_999_99, 0];
    let fallback = 0.1;
    vi.spyOn(Math, "random").mockImplementation(() => queue.shift() ?? (fallback += 0.01));
    const fake = fakeServer();
    const bytes = new Uint8Array(0);
    const first = fake.client.upload({ name: "a", bytes });
    const second = fake.client.upload({ name: "b", bytes });
    const third = fake.client.upload({ name: "c", bytes });
    const numbers = fake.requests().map((step) => (step.params as { transfer: number }).transfer);
    expect(numbers).toEqual([1, 1 + Math.floor(0.5 * maxUploadTransfer), maxUploadTransfer]);
    const [firstRequest] = fake.requests();
    fake.send({ type: "reply", id: firstRequest!.id, result: { attachment } });
    await first;
    const fourth = fake.client.upload({ name: "d", bytes });
    expect((fake.requests().at(-1)!.params as { transfer: number }).transfer).toBe(1);
    fake.client.close();
    await Promise.allSettled([second, third, fourth]);
  });

  test("fails at once without the unsent-bytes option, and sends nothing", async () => {
    const fake = fakeServer({ withUnsent: false });
    const before = fake.steps.length;
    await expect(fake.client.upload({ name: "a", bytes: bytesOf(10) })).rejects.toBeInstanceOf(
      Error,
    );
    expect(fake.steps).toHaveLength(before);
    expect(fake.requests()).toHaveLength(0);
  });

  test("an error reply stops the frames", async () => {
    const fake = fakeServer();
    const upload = fake.client.upload({ name: "big", bytes: bytesOf(10 * mebibyte) });
    expect(fake.frames()).toHaveLength(4);
    fake.send({
      type: "reply",
      id: fake.requests()[0]!.id,
      error: { code: "too_many_uploads", message: "Too many" },
    });
    await expect(upload).rejects.toBeInstanceOf(CallError);
    fake.carrierSendsEverything();
    await flush();
    expect(fake.frames()).toHaveLength(4);
  });

  test("the end of the connection stops the frames", async () => {
    const fake = fakeServer();
    const upload = fake.client.upload({ name: "big", bytes: bytesOf(10 * mebibyte) });
    fake.client.streamClosed();
    fake.setUnsent(0);
    fake.client.drained();
    await expect(upload).rejects.toBeInstanceOf(CallError);
    fake.carrierSendsEverything();
    await flush();
    expect(fake.frames()).toHaveLength(4);
  });

  test("a signal drops the upload at once and stops its frames", async () => {
    const fake = fakeServer();
    const controller = new AbortController();
    const reason = new Error("The user gave up");
    const upload = fake.client.upload(
      { name: "big", bytes: bytesOf(10 * mebibyte) },
      { signal: controller.signal },
    );
    expect(fake.frames()).toHaveLength(4);
    controller.abort(reason);
    fake.setUnsent(0);
    fake.client.drained();
    await expect(upload).rejects.toBe(reason);
    fake.carrierSendsEverything();
    await flush();
    expect(fake.frames()).toHaveLength(4);
    expect(fake.requests().map(({ method }) => method)).toEqual(["attachments.upload"]);
  });

  test("a signal already aborted rejects without sending anything", async () => {
    const fake = fakeServer();
    const before = fake.steps.length;
    const reason = new Error("Already gone");
    await expect(
      fake.client.upload({ name: "a", bytes: bytesOf(10) }, { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(fake.steps).toHaveLength(before);
  });
});

describe("a call with a signal", () => {
  test("is dropped at once with the signal's reason, and its late reply is ignored", async () => {
    const fake = fakeServer();
    const controller = new AbortController();
    const reason = new Error("Dropped");
    const call = fake.client.call("ping", {}, { signal: controller.signal });
    const [request] = fake.requests();
    controller.abort(reason);
    await expect(call).rejects.toBe(reason);
    fake.send({ type: "reply", id: request!.id, result: {} });
    const next = fake.client.call("ping");
    fake.send({ type: "reply", id: request!.id + 1, result: {} });
    expect(await next).toEqual({});
    expect(fake.client.end).toBeUndefined();
  });

  test("with a signal already aborted rejects with its reason and sends nothing", async () => {
    const fake = fakeServer();
    const reason = new Error("Already gone");
    await expect(fake.client.call("ping", {}, { signal: AbortSignal.abort(reason) })).rejects.toBe(
      reason,
    );
    expect(fake.requests()).toHaveLength(0);
  });
});

test("a failed data write closes the carrier with the cause and settles the upload", async () => {
  const failure = new Error("data write failed");
  const close = vi.fn();
  let fail = false;
  const client = new ClientConnection({
    app: serverHello.app,
    write() {
      if (fail) throw failure;
    },
    close,
    unsentBytes() {
      fail = true;
      return 0;
    },
  });
  client.open();
  client.receive(concat(preamble, encodeMessage(serverHello)));
  await expect(client.upload({ name: "a", bytes: bytesOf(1) })).rejects.toBeInstanceOf(CallError);
  expect(close).toHaveBeenCalledWith(failure);
});

test("a sliced upload waits for space and reads just the next frame", async () => {
  const fake = fakeServer();
  fake.setUnsent(maxUploadUnsentBytes);
  const read = vi.fn(async (_at: number, length: number) => new Uint8Array(length));
  const upload = fake.client.upload({ name: "lake.mp4", size: maxDataBytes + 7, read });
  expect(read).not.toHaveBeenCalled();
  fake.setUnsent(0);
  fake.carrierSendsEverything();
  await flush();
  expect(read.mock.calls).toEqual([
    [0, maxDataBytes],
    [maxDataBytes, 7],
  ]);
  expect(fake.frames().map((f) => f.data.length)).toEqual([maxDataBytes, 7]);
  fake.send({ type: "reply", id: fake.requests()[0]!.id, result: { attachment } });
  await upload;
});

test("a failed slice on an older server reports a read error without sending a new method", async () => {
  const fake = fakeServer();
  await expect(
    fake.client.upload({ name: "clip.mp4", size: 1, read: async () => new Uint8Array() }),
  ).rejects.toThrow("The file could not be read. Attach it again.");
  expect(fake.requests().map((request) => request.method)).toEqual(["attachments.upload"]);
});
