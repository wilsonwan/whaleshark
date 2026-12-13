import { describe, expect, test } from "vite-plus/test";
import { eventExamples, messageExamples, methodExamples } from "./examples.ts";
import { encodeFrame, frameKind, maxFrameLengthBeforeHello, preamble } from "./frame.ts";
import {
  byeReason,
  errorCode,
  messageSchemas,
  namePattern,
  parseMessage,
  type MessageType,
} from "./messages.ts";
import { events, methods } from "./methods.ts";
import { MessageReader, type ReadResult } from "./reader.ts";
import { concat } from "./test-random.ts";

const text = new TextEncoder();
const frame = (json: string) => encodeFrame(frameKind.message, text.encode(json));
const parse = (json: string) => parseMessage(text.encode(json));

/** Reads a stream of the preamble, a hello and the given frames, and returns what follows the hello. */
function readAfterHello(...frames: Uint8Array[]): ReadResult[] {
  const reader = new MessageReader();
  reader.push(concat(preamble, frame(JSON.stringify(messageExamples.hello[0]))));
  expect(reader.next()).toMatchObject({ kind: "message", message: { type: "hello" } });
  reader.helloAccepted();
  reader.push(concat(...frames));
  const results: ReadResult[] = [];
  for (let result = reader.next(); result; result = reader.next()) {
    results.push(result);
    if (result.kind !== "message") break;
  }
  return results;
}

describe("examples", () => {
  test.each(Object.keys(messageSchemas) as MessageType[])(
    "every %s example parses against its schema",
    (type) => {
      expect(messageExamples[type].length).toBeGreaterThan(0);
      for (const example of messageExamples[type]) {
        expect(parse(JSON.stringify(example))).toEqual({ kind: "message", message: example });
      }
    },
  );

  test("every method has example params and results that parse", () => {
    for (const [name, spec] of Object.entries(methods)) {
      const examples = methodExamples[name as keyof typeof methods];
      expect(examples.params.length).toBeGreaterThan(0);
      expect(examples.result.length).toBeGreaterThan(0);
      for (const params of examples.params) expect(spec.params.parse(params)).toEqual(params);
      for (const result of examples.result) expect(spec.result.parse(result)).toEqual(result);
    }
  });

  test("every event has example data that parses", () => {
    for (const [name, spec] of Object.entries(events)) {
      const examples = eventExamples[name as keyof typeof events];
      expect(examples.length).toBeGreaterThan(0);
      for (const data of examples) expect(spec.data.parse(data)).toEqual(data);
    }
  });

  test("method and event names are ASCII words joined by dots, each starting in lowercase", () => {
    for (const name of [...Object.keys(methods), ...Object.keys(events)]) {
      expect(name).toMatch(namePattern);
    }
    expect("directory.subscribe").toMatch(namePattern);
    expect("sessions.setMode").toMatch(namePattern);
    expect("Directory").not.toMatch(namePattern);
    expect("sessions.SetMode").not.toMatch(namePattern);
    expect("set_mode").not.toMatch(namePattern);
    expect("a..b").not.toMatch(namePattern);
  });

  test("the error codes and bye reasons are the ones this version defines", () => {
    expect(Object.values(errorCode)).toEqual([
      "setup_busy",
      "unknown_method",
      "invalid_params",
      "internal",
      "too_large",
      "not_found",
      "conflict",
      "limit_reached",
      "not_a_folder",
      "permission_denied",
      "not_allowed",
      "already_added",
      "too_many_projects",
      "invalid_url",
      "already_exists",
      "too_many_clones",
      "network_failed",
      "failed",
      "timed_out",
      "browser_unavailable",
      "browser_not_shared",
      "unknown_agent",
      "agent_unavailable",
      "session_busy",
      "request_closed",
      "mode_unavailable",
      "model_unavailable",
      "too_many_sessions",
      "session_archived",
      "too_many_subscriptions",
      "forge_unavailable",
      "forge_signed_out",
      "forge_busy",
      "forge_failed",
      "pull_request_closed",
      "forge_conflict",
      "merge_refused",
      "forge_rate_limited",
      "forge_no_permission",
      "generation_busy",
      "same_branch",
      "not_on_forge",
      "git_unavailable",
      "not_a_repository",
      "git_busy",
      "git_failed",
      "changed",
      "operation_in_progress",
      "no_branch",
      "nothing_to_commit",
      "no_upstream",
      "no_remote",
      "hook_failed",
      "signing_failed",
      "diverged",
      "rejected",
      "authentication_failed",
      "download_busy",
      "no_space",
      "checksum_mismatch",
      "download_failed",
      "word_list_full",
      "term_exists",
      "heard_as_taken",
      "dictation_busy",
      "engine_failed",
      "engine_timeout",
      "model_missing",
      "cloud_consent_needed",
      "cloud_key_missing",
      "audio_out_of_order",
      "not_a_file",
      "outside_folder",
      "files_busy",
      "queue_full",
      "unsupported",
      "already_sent",
      "fetch_failed",
      "invalid_branch",
      "branch_exists",
      "terminals_unavailable",
      "too_many_terminals",
      "too_many_attachments",
      "terminal_busy",
      "terminal_exited",
      "superseded",
      "too_many_uploads",
      "storage_full",
      "page_removed",
      "worktree_missing",
      "worktree_removed",
      "busy",
    ]);
    expect(Object.values(byeReason)).toEqual([
      "incompatible",
      "protocol_error",
      "hello_timeout",
      "busy",
      "stopping",
    ]);
  });
});

describe("fields", () => {
  test("unknown fields are dropped, at the top and inside", () => {
    const parsed = parse(
      '{"type":"hello","protocol":1,"features":[],"app":{"name":"a","version":"1","os":"x"},"extra":true}',
    );
    expect(parsed).toEqual({
      kind: "message",
      message: { type: "hello", protocol: 1, features: [], app: { name: "a", version: "1" } },
    });
    expect(parse('{"type":"bye","reason":"r","message":"m","detail":{"a":1}}')).toEqual({
      kind: "message",
      message: { type: "bye", reason: "r", message: "m" },
    });
  });

  test("__proto__ and constructor are ordinary unknown fields", () => {
    const parsed = parse(
      '{"type":"bye","reason":"r","message":"m","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}',
    );
    expect(parsed).toEqual({
      kind: "message",
      message: { type: "bye", reason: "r", message: "m" },
    });
    if (parsed.kind !== "message") throw new Error("expected a message");
    expect(Object.getPrototypeOf(parsed.message)).toBe(Object.prototype);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(parse('{"type":"__proto__"}')).toEqual({ kind: "unknown_type", type: "__proto__" });
    expect(parse('{"type":"constructor"}')).toEqual({ kind: "unknown_type", type: "constructor" });
  });

  test("a request with no params reads as one with empty params", () => {
    expect(parse('{"type":"request","id":1,"method":"ping"}')).toEqual({
      kind: "message",
      message: { type: "request", id: 1, method: "ping" },
    });
  });

  test("a request's params are read by the method's schema, not by the envelope", () => {
    expect(parse('{"type":"request","id":1,"method":"ping","params":[]}')).toMatchObject({
      kind: "message",
    });
  });

  test("ids from 0 to 2^53 - 1 are valid, and nothing else", () => {
    for (const id of ["0", "9007199254740991"]) {
      expect(parse(`{"type":"reply","id":${id},"result":{}}`).kind).toBe("message");
    }
    for (const id of ["-1", "1.5", '"1"', "9007199254740992", "null", "1e400"]) {
      expect(parse(`{"type":"request","id":${id},"method":"ping"}`).kind, id).toBe("invalid");
    }
  });

  test("hello limits: 256 features of 1 to 64 characters, app texts of 1 to 100 characters", () => {
    const hello = (features: string[], name = "a", version = "1") =>
      JSON.stringify({ type: "hello", protocol: 1, features, app: { name, version } });
    const many = Array.from({ length: 256 }, (_, i) => `f${i}`);
    expect(parse(hello(many)).kind).toBe("message");
    expect(parse(hello([...many, "x"])).kind).toBe("invalid");
    expect(parse(hello(["a".repeat(64)])).kind).toBe("message");
    expect(parse(hello(["a".repeat(65)])).kind).toBe("invalid");
    expect(parse(hello(["🐋".repeat(64)])).kind).toBe("message");
    expect(parse(hello(["🐋".repeat(65)])).kind).toBe("invalid");
    expect(parse(hello([""])).kind).toBe("invalid");
    expect(parse(hello([], "a".repeat(100))).kind).toBe("message");
    expect(parse(hello([], "🐋".repeat(100))).kind).toBe("message");
    expect(parse(hello([], "a".repeat(101))).kind).toBe("invalid");
    expect(parse(hello([], "a".repeat(500))).kind).toBe("invalid");
    expect(parse(hello([], "")).kind).toBe("invalid");
    expect(parse(hello([], "a", "v".repeat(101))).kind).toBe("invalid");
  });

  test("params, result, data and error are objects, never a bare value or an array", () => {
    expect(parse('{"type":"reply","id":1,"result":[]}').kind).toBe("invalid");
    expect(parse('{"type":"reply","id":1,"result":null}').kind).toBe("invalid");
    expect(parse('{"type":"reply","id":1,"error":"no"}').kind).toBe("invalid");
    expect(parse('{"type":"event","name":"a","data":1}').kind).toBe("invalid");
    expect(parse('{"type":"event","name":"a"}').kind).toBe("invalid");
  });

  test("a reply carries exactly one of result and error", () => {
    expect(parse('{"type":"reply","id":1}').kind).toBe("invalid");
    expect(
      parse('{"type":"reply","id":1,"result":{},"error":{"code":"x","message":"y"}}').kind,
    ).toBe("invalid");
  });
});

describe("validation and unknown things", () => {
  test("a message with a field it does not know: the field is ignored", () => {
    const results = readAfterHello(
      frame('{"type":"request","id":1,"method":"ping","params":{},"extra":true}'),
    );
    expect(results).toEqual([
      { kind: "message", message: { type: "request", id: 1, method: "ping", params: {} } },
    ]);
  });

  test("a message with a type it does not know: ignored, and reading goes on", () => {
    expect(
      readAfterHello(
        frame('{"type":"something-new"}'),
        frame('{"type":"request","id":2,"method":"ping"}'),
      ),
    ).toEqual([{ kind: "message", message: { type: "request", id: 2, method: "ping" } }]);
  });

  test("a message of a type it does not know before the hello is ignored too", () => {
    const reader = new MessageReader();
    reader.push(
      concat(
        preamble,
        frame('{"type":"something-new"}'),
        frame(JSON.stringify(messageExamples.hello[0])),
      ),
    );
    expect(reader.next()).toMatchObject({ kind: "message", message: { type: "hello" } });
  });

  test("a frame of a kind it does not know: skipped, and reading goes on", () => {
    expect(
      readAfterHello(
        encodeFrame(0x7f, new Uint8Array([1, 2, 3])),
        encodeFrame(0x7f, text.encode("not json")),
        frame('{"type":"request","id":3,"method":"ping"}'),
      ),
    ).toEqual([{ kind: "message", message: { type: "request", id: 3, method: "ping" } }]);
  });

  test("an event with a name it does not know reads as an event, for the reader to ignore", () => {
    expect(readAfterHello(frame('{"type":"event","name":"new.thing","data":{}}'))).toEqual([
      { kind: "message", message: { type: "event", name: "new.thing", data: {} } },
    ]);
  });

  test("a feature flag it does not know is kept in the hello, for the compatibility rule to ignore", () => {
    expect(
      parse(
        '{"type":"hello","protocol":1,"features":["new.flag"],"app":{"name":"a","version":"1"}}',
      ),
    ).toMatchObject({ kind: "message", message: { features: ["new.flag"] } });
  });

  test.each([
    ["a request with no id", '{"type":"request","method":"ping"}'],
    ["a request with no method", '{"type":"request","id":1}'],
    [
      "a reply with both result and error",
      '{"type":"reply","id":1,"result":{},"error":{"code":"a","message":"b"}}',
    ],
    ["an error with no code", '{"type":"reply","id":1,"error":{"message":"b"}}'],
    ["a bye with no reason", '{"type":"bye","message":"m"}'],
    ["a hello with no app", '{"type":"hello","protocol":1,"features":[]}'],
    [
      "a hello with a fractional protocol",
      '{"type":"hello","protocol":1.5,"features":[],"app":{"name":"a","version":"1"}}',
    ],
  ])("a known type with a wrong envelope field, %s: a protocol error", (_, json) => {
    expect(readAfterHello(frame(json))).toEqual([
      { kind: "protocol_error", problem: expect.stringMatching(/ message is invalid: /) as string },
    ]);
  });

  test.each([
    ["invalid UTF-8", new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])],
    ["a truncated UTF-8 character", new Uint8Array([0x7b, 0x22, 0xe6, 0x97, 0x22, 0x7d])],
    ["a byte order mark", concat(new Uint8Array([0xef, 0xbb, 0xbf]), text.encode('{"type":"x"}'))],
    ["not JSON", text.encode("{type:hello}")],
    ["an array", text.encode("[]")],
    ["a string", text.encode('"hello"')],
    ["null", text.encode("null")],
    ["an object with no type", text.encode("{}")],
    ["a number type", text.encode('{"type":7}')],
    ["1 MiB of [", text.encode("[".repeat(1024 * 1024))],
    ["an empty body", new Uint8Array()],
  ])("a message frame holding %s: a protocol error", (_, body) => {
    expect(readAfterHello(encodeFrame(frameKind.message, body))).toEqual([
      { kind: "protocol_error", problem: expect.stringMatching(/^a message /) as string },
    ]);
  });

  test("a frame length out of bounds: a protocol error", () => {
    const header = (length: number) => {
      const bytes = new Uint8Array(4);
      new DataView(bytes.buffer).setUint32(0, length);
      return bytes;
    };
    expect(readAfterHello(header(0))).toEqual([
      { kind: "protocol_error", problem: "a frame has a length of 0" },
    ]);
    expect(readAfterHello(header(0xffff_ffff))).toEqual([
      {
        kind: "protocol_error",
        problem: "a frame of 4294967295 bytes is over the limit of 16777216 bytes",
      },
    ]);
  });

  test("before the hello, a frame over 64 KiB: a protocol error", () => {
    const reader = new MessageReader();
    reader.push(concat(preamble, encodeFrame(0x7f, new Uint8Array(maxFrameLengthBeforeHello))));
    expect(reader.next()).toEqual({
      kind: "protocol_error",
      problem: "a frame of 65537 bytes is over the limit of 65536 bytes",
    });
  });

  test("a stream that does not start with the preamble: closed without a bye", () => {
    const reader = new MessageReader();
    reader.push(frame(JSON.stringify(messageExamples.hello[0])));
    expect(reader.next()).toEqual({ kind: "no_preamble" });
  });

  test("after a protocol error the reader reads nothing more", () => {
    const reader = new MessageReader();
    reader.push(concat(preamble, frame("[]")));
    expect(reader.next()).toMatchObject({ kind: "protocol_error" });
    reader.push(frame(JSON.stringify(messageExamples.hello[0])));
    expect(reader.next()).toMatchObject({ kind: "protocol_error" });
  });
});
