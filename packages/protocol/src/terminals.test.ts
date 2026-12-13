import { describe, expect, test } from "vite-plus/test";
import { ClientConnection, type KnownEvent } from "./client.ts";
import { eventExamples, methodExamples } from "./examples.ts";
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
  terminalsCreateParamsSchema,
  terminalsDetachParamsSchema,
  terminalsResizeParamsSchema,
  terminalsResyncSchema,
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

describe("terminal examples", () => {
  test("they hold a terminal in each state, one with a title and one started by an agent", () => {
    const terminals = methodExamples["terminals.list"].result.flatMap(
      (result) => (result as { terminals: Record<string, unknown>[] }).terminals,
    );
    expect(new Set(terminals.map((entry) => entry.state))).toEqual(
      new Set(["running", "exited", "lost"]),
    );
    expect(terminals.some((entry) => typeof entry.title === "string")).toBe(true);
    expect(terminals.some((entry) => entry.startedBy === "agent")).toBe(true);
    expect(eventExamples["terminals.changed"].length).toBeGreaterThan(0);
  });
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

describe("terminal sizes", () => {
  const size = (cols: number, rows: number) => ({ target, cols, rows });

  test.each([
    [20, 5, true],
    [400, 200, true],
    [19, 5, false],
    [401, 200, false],
    [20, 4, false],
    [400, 201, false],
    [20.5, 5, false],
  ])("cols %d and rows %d are accepted: %s", (cols, rows, ok) => {
    expect(accepts(terminalsCreateParamsSchema, size(cols, rows))).toBe(ok);
    expect(accepts(terminalsResizeParamsSchema, { terminal: "a", cols, rows })).toBe(ok);
  });
});

describe("terminal input", () => {
  test("65,536 bytes are accepted and 65,537 are refused", () => {
    expect(accepts(terminalInputSchema, "a".repeat(maxTerminalInputBytes))).toBe(true);
    expect(accepts(terminalInputSchema, "a".repeat(maxTerminalInputBytes + 1))).toBe(false);
  });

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

describe("transfer numbers", () => {
  test.each([
    [0, false],
    [1, true],
    [maxTransfer, true],
    [maxTransfer + 1, false],
    [1.5, false],
    [-1, false],
  ])("transfer %d is accepted: %s", (transfer, ok) => {
    expect(accepts(terminalsDetachParamsSchema, { transfer })).toBe(ok);
    expect(accepts(terminalsAttachParamsSchema, { terminal: "a", transfer })).toBe(ok);
    expect(accepts(terminalsResyncSchema, { transfer, offset: 0, snapshotBytes: 0 })).toBe(ok);
  });
});

describe("terminal ids", () => {
  const attach = (id: string) =>
    accepts(terminalsAttachParamsSchema, { terminal: id, transfer: 1 });

  test("1 to 64 ASCII letters, digits and hyphens are accepted", () => {
    expect(attach("a")).toBe(true);
    expect(attach("Az09-")).toBe(true);
    expect(attach("a".repeat(64))).toBe(true);
  });

  test("none, 65 characters and any other character are refused", () => {
    expect(attach("")).toBe(false);
    expect(attach("a".repeat(65))).toBe(false);
    for (const id of ["a b", "a_b", "a.b", "é", "a/b", "a\n"]) expect(attach(id)).toBe(false);
  });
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

  test("a title is at most 200 characters, and a name at most 32", () => {
    expect(accepts(terminalSchema, terminal({ title: "a".repeat(200) }))).toBe(true);
    expect(accepts(terminalSchema, terminal({ title: "a".repeat(201) }))).toBe(false);
    expect(accepts(terminalSchema, terminal({ name: "a".repeat(33) }))).toBe(false);
  });

  test("the target is a project or a session, not both", () => {
    expect(accepts(terminalSchema, terminal({ target: { project: "api" } }))).toBe(true);
    expect(accepts(terminalSchema, terminal({ target: { project: "api", session: "s" } }))).toBe(
      false,
    );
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
