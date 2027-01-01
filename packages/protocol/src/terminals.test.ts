import { describe, expect, test } from "vite-plus/test";
import { ClientConnection, type KnownEvent } from "./client.ts";
import { methodExamples } from "./examples.ts";
import {
  decodeDataBody,
  encodeDataFrame,
  encodeFrame,
  FrameDecoder,
  frameKind,
  maxDataBytes,
  maxTransfer,
  preamble,
} from "./frame.ts";
import { encodeMessage, type Hello } from "./messages.ts";
import { MessageReader } from "./reader.ts";
import { concat } from "./test-random.ts";
import {
  maxTerminalInputBytes,
  terminalInputSchema,
  terminalSchema,
  terminalsAttachParamsSchema,
  terminalsOpenPageSchema,
  terminalsCreateParamsSchema,
} from "./terminals.ts";

const target = { session: "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a" };
const terminal = (fields: Record<string, unknown> = {}) => ({
  ...methodExamples["terminals.list"].result
    .flatMap((result) => (result as { terminals: unknown[] }).terminals)
    .find((entry) => (entry as { state: string }).state === "running")!,
  ...fields,
});

const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

test("terminals carry an optional bounded shell warning outside their output", () => {
  const shellWarning = "Git Bash is no longer installed. Using Automatic (PowerShell 7).";
  expect(terminalSchema.parse(terminal({ shellWarning })).shellWarning).toBe(shellWarning);
  expect(terminalSchema.parse(terminal()).shellWarning).toBeUndefined();
  expect(accepts(terminalSchema, terminal({ shellWarning: "x".repeat(129) }))).toBe(false);
});

test("job names count code points and belong to a session", () => {
  const valid = { target, cols: 80, rows: 24, job: "🐋".repeat(60) };
  expect(accepts(terminalsCreateParamsSchema, valid)).toBe(true);
  expect(accepts(terminalsCreateParamsSchema, { ...valid, target: { project: "p" } })).toBe(false);
  expect(accepts(terminalSchema, terminal({ target: { project: "p" }, job: "Build" }))).toBe(false);
  for (const job of ["", valid.job + "x", "a\n", "b\u0085", "\ud800", "\udfff"]) {
    expect(accepts(terminalsCreateParamsSchema, { ...valid, job })).toBe(false);
    expect(accepts(terminalSchema, terminal({ job }))).toBe(false);
  }
});

describe("terminal input", () => {
  test("characters are counted as UTF-8 bytes", () => {
    const edge = maxTerminalInputBytes;
    expect(accepts(terminalInputSchema, "é".repeat(edge / 2))).toBe(true);
    expect(accepts(terminalInputSchema, "é".repeat(edge / 2 + 1))).toBe(false);
    expect(accepts(terminalInputSchema, "中".repeat(21_845))).toBe(true);
    expect(accepts(terminalInputSchema, "中".repeat(21_846))).toBe(false);
    expect(accepts(terminalInputSchema, "🐋".repeat(edge / 4))).toBe(true);
    expect(accepts(terminalInputSchema, "🐋".repeat(edge / 4) + "a")).toBe(false);
  });

  test("no text, and a lone surrogate, are refused; control characters are accepted", () => {
    expect(accepts(terminalInputSchema, "")).toBe(false);
    expect(accepts(terminalInputSchema, "\ud800")).toBe(false);
    expect(accepts(terminalInputSchema, "a\udc00b")).toBe(false);
    expect(accepts(terminalInputSchema, "\ud83d")).toBe(false);
    expect(accepts(terminalInputSchema, "🐋")).toBe(true);
    expect(accepts(terminalInputSchema, "\u0003\u001b[A\r\0")).toBe(true);
  });
});

test("a transfer number is from 1 to the largest a data frame holds", () => {
  for (const [transfer, ok] of [
    [0, false],
    [1, true],
    [maxTransfer, true],
    [maxTransfer + 1, false],
  ] as const) {
    expect(accepts(terminalsAttachParamsSchema, { terminal: "a", transfer }), `${transfer}`).toBe(
      ok,
    );
  }
});

describe("a terminal", () => {
  const exited = { state: "exited", exit: { code: 1, signal: null } };

  test("exit is present exactly when the state is exited", () => {
    expect(accepts(terminalSchema, terminal())).toBe(true);
    expect(accepts(terminalSchema, terminal(exited))).toBe(true);
    expect(accepts(terminalSchema, terminal({ exit: exited.exit }))).toBe(false);
    expect(accepts(terminalSchema, terminal({ state: "exited" }))).toBe(false);
    expect(accepts(terminalSchema, terminal({ state: "lost", exit: exited.exit }))).toBe(false);
    expect(accepts(terminalSchema, terminal({ state: "lost" }))).toBe(true);
  });
});

describe("data frames", () => {
  const bodyOf = (frame: Uint8Array) => {
    const decoder = new FrameDecoder(maxDataBytes + 16);
    decoder.push(preamble);
    decoder.push(frame);
    const result = decoder.next();
    if (!result || "error" in result) throw new Error("no frame");
    return result.frame;
  };

  test("a frame encodes a transfer and its data, and decodes to them", () => {
    for (const transfer of [1, 258, maxTransfer]) {
      const data = new Uint8Array([0, 1, 255, 7]);
      const frame = bodyOf(encodeDataFrame(transfer, data));
      expect(frame.kind).toBe(frameKind.data);
      expect([...frame.body.subarray(0, 4)]).toEqual([
        transfer >>> 24,
        (transfer >>> 16) & 255,
        (transfer >>> 8) & 255,
        transfer & 255,
      ]);
      expect(decodeDataBody(frame.body)).toEqual({ transfer, data });
    }
  });

  test("1,048,576 bytes are accepted and 1,048,577 are refused", () => {
    expect(decodeDataBody(bodyOf(encodeDataFrame(3, new Uint8Array(maxDataBytes))).body)).toEqual({
      transfer: 3,
      data: new Uint8Array(maxDataBytes),
    });
    expect(() => encodeDataFrame(3, new Uint8Array(maxDataBytes + 1))).toThrow(RangeError);
    expect(
      decodeDataBody(concat(new Uint8Array([0, 0, 0, 3]), new Uint8Array(maxDataBytes + 1))),
    ).toBe(undefined);
  });

  test("no data, a bad transfer and a short body are refused", () => {
    expect(() => encodeDataFrame(1, new Uint8Array(0))).toThrow(RangeError);
    expect(() => encodeDataFrame(0, new Uint8Array(1))).toThrow(RangeError);
    expect(() => encodeDataFrame(maxTransfer + 1, new Uint8Array(1))).toThrow(RangeError);
    expect(() => encodeDataFrame(1.5, new Uint8Array(1))).toThrow(RangeError);
    expect(decodeDataBody(new Uint8Array(0))).toBe(undefined);
    expect(decodeDataBody(new Uint8Array([0, 0, 0, 1]))).toBe(undefined);
    expect(decodeDataBody(new Uint8Array([0, 0, 0, 0, 9]))).toBe(undefined);
  });

  test("a decoded body reads at its offset in a larger buffer", () => {
    const buffer = new Uint8Array([9, 9, 0, 0, 0, 5, 42, 43]);
    expect(decodeDataBody(buffer.subarray(2))).toEqual({
      transfer: 5,
      data: new Uint8Array([42, 43]),
    });
  });
});

const serverHello: Hello = {
  type: "hello",
  protocol: 1,
  features: [],
  app: { name: "fake-server", version: "9.9.9" },
};
const changed = (id: string): Parameters<typeof encodeMessage>[0] => ({
  type: "event",
  name: "terminals.removed",
  data: { terminal: id },
});

function connect(onData?: (transfer: number, data: Uint8Array) => void) {
  const log: string[] = [];
  const events: KnownEvent[] = [];
  const client = new ClientConnection({
    app: { name: "test-client", version: "1.0.0" },
    write: () => {},
    close: () => {},
    onEvent: (event) => {
      events.push(event);
      log.push(`event ${(event.data as { terminal: string }).terminal}`);
    },
    onData:
      onData &&
      ((transfer, data) => {
        onData(transfer, data);
        log.push(`data ${transfer}:${[...data].join(",")}`);
      }),
  });
  client.open();
  client.receive(concat(preamble, encodeMessage(serverHello)));
  return { client, events, log };
}

describe("a client connection and data frames", () => {
  const stream = concat(
    encodeMessage(changed("a")),
    encodeDataFrame(7, new Uint8Array([1, 2])),
    encodeMessage(changed("b")),
    encodeDataFrame(8, new Uint8Array([3])),
    encodeDataFrame(7, new Uint8Array([4])),
  );

  test("without onData it skips data frames and goes on", async () => {
    const { client, log } = connect();
    client.receive(stream);
    expect(log).toEqual(["event a", "event b"]);
    expect(client.end).toBeUndefined();
    const call = client.call("ping");
    client.receive(encodeMessage({ type: "reply", id: 1, result: {} }));
    expect(await call).toEqual({});
  });

  test("with onData it receives the frames in order with the events", () => {
    const { client, log } = connect(() => {});
    client.receive(stream);
    expect(log).toEqual(["event a", "data 7:1,2", "event b", "data 8:3", "data 7:4"]);
  });

  test("frames split anywhere arrive the same", () => {
    const { client, log } = connect(() => {});
    for (let i = 0; i < stream.length; i += 3) client.receive(stream.subarray(i, i + 3));
    expect(log).toEqual(["event a", "data 7:1,2", "event b", "data 8:3", "data 7:4"]);
  });

  test("with onData, an invalid data frame ends the connection with a protocol error", () => {
    const { client } = connect(() => {});
    client.receive(encodeFrame(frameKind.data, new Uint8Array([0, 0, 0, 0, 1])));
    expect(client.end).toEqual({
      kind: "protocol_error",
      problem: "a data frame is invalid",
    });
  });

  test("without onData, an invalid data frame is skipped", () => {
    const { client, log } = connect();
    client.receive(
      concat(
        encodeFrame(frameKind.data, new Uint8Array([0, 0, 0, 0, 1])),
        encodeMessage(changed("a")),
      ),
    );
    expect(client.end).toBeUndefined();
    expect(log).toEqual(["event a"]);
  });
});

describe("a message reader and data frames", () => {
  test("it passes data frames to onData between messages, and stops after an invalid one", () => {
    const seen: string[] = [];
    const reader = new MessageReader({
      onData: (transfer, data) => seen.push(`data ${transfer}:${data.length}`),
    });
    reader.push(
      concat(
        preamble,
        encodeMessage(serverHello),
        encodeDataFrame(2, new Uint8Array(3)),
        encodeFrame(frameKind.data, new Uint8Array([1, 2])),
        encodeDataFrame(9, new Uint8Array(1)),
      ),
    );
    expect(reader.next()).toMatchObject({ kind: "message" });
    expect(reader.next()).toEqual({ kind: "protocol_error", problem: "a data frame is invalid" });
    expect(reader.next()).toEqual({ kind: "protocol_error", problem: "a data frame is invalid" });
    expect(seen).toEqual(["data 2:3"]);
  });
});

test("opening a terminal page preserves the complete address and uses a valid attachment", () => {
  const link = "https://example.org:4321/π?from=terminal#continue";
  const event = { terminal: "t-1", transfer: maxTransfer, url: link };
  expect(terminalsOpenPageSchema.parse(event)).toEqual(event);
  for (const url of [
    "http://localhost:4321/?q=a|b",
    "http://localhost:4321/#/x?y={z}",
    "http://localhost:4321/#a#b",
    "http://dev_box:3000/",
    "http://%6cocalhost:4321/",
    "https://münchen.de/",
  ])
    expect(terminalsOpenPageSchema.parse({ ...event, url }).url).toBe(url);
  const prefix = "http://[::1]/";
  const full = prefix + "🐋".repeat(2048 - prefix.length);
  expect(terminalsOpenPageSchema.parse({ ...event, url: full }).url).toBe(full);
  for (const url of [
    full + "x",
    "ftp://localhost",
    "http:///test",
    "https://@site",
    "http://user:x@site",
    "http://host:",
    "http://host:0",
    "http://host:65536",
    "http://host:x",
    "https://host/\\",
    "https://host/\n",
    "http://host/ a",
    "http://host/\u0085",
    "http://host/%GG",
    "https://[::",
  ]) {
    expect(accepts(terminalsOpenPageSchema, { ...event, url }), url).toBe(false);
  }
  for (const bad of [{ transfer: 0 }, { transfer: maxTransfer + 1 }, { terminal: "bad/id" }])
    expect(accepts(terminalsOpenPageSchema, { ...event, ...bad })).toBe(false);
});
