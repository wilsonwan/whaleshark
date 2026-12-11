import { describe, expect, test } from "vite-plus/test";
import {
  attachmentSchema,
  attachmentsUploadParamsSchema,
  maxAttachmentNameLength,
  maxFileBytes,
  maxMessageAttachments,
} from "./attachments.ts";
import { itemExamples, methodExamples } from "./examples.ts";
import { encodeDataFrame, maxTransfer, preamble } from "./frame.ts";
import { encodeMessage, type Message } from "./messages.ts";
import { MessageReader } from "./reader.ts";
import { itemContentSchema } from "./timeline.ts";
import { queueEntrySchema, sessionsSendParamsSchema } from "./sessions.ts";
import { Random, concat } from "./test-random.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const ids = (count: number) => Array.from({ length: count }, (_, index) => `a${index}`);
const upload = { name: "photo.png", size: 10, transfer: 1 };
const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("upload data frames", () => {
  test("a reader hands over the bytes of a client's frame with their transfer, in order", () => {
    const first = new Random(101).bytes(1000);
    const second = new Random(102).bytes(5);
    const request: Message = {
      type: "request",
      id: 1,
      method: "attachments.upload",
      params: { ...upload, size: 1005, transfer: 9 },
    };
    const received: { transfer: number; data: number[] }[] = [];
    const reader = new MessageReader({
      onData: (transfer, data) => received.push({ transfer, data: [...data] }),
    });
    reader.helloAccepted();
    reader.push(
      concat(
        preamble,
        encodeMessage(request),
        encodeDataFrame(9, first),
        encodeDataFrame(9, second),
      ),
    );
    const read = reader.next();
    expect(read).toEqual({ kind: "message", message: request });
    expect(reader.next()).toBeUndefined();
    expect(received).toEqual([
      { transfer: 9, data: [...first] },
      { transfer: 9, data: [...second] },
    ]);
  });
});

describe("attachments.upload", () => {
  test("every example parses, with an image, a file and an empty file", () => {
    const { params, result } = methodExamples["attachments.upload"];
    for (const value of params) expect(attachmentsUploadParamsSchema.parse(value)).toEqual(value);
    const kinds = result.map(
      (value) => attachmentSchema.parse((value as never)["attachment"]).kind,
    );
    expect(kinds).toEqual(expect.arrayContaining(["image", "file"]));
    expect(params.some((value) => (value as { size: number }).size === 0)).toBe(true);
  });

  test("a name has 1 to 255 characters", () => {
    const name = (length: number) =>
      accepts(attachmentsUploadParamsSchema, { ...upload, name: "🐋".repeat(length) });
    expect(maxAttachmentNameLength).toBe(255);
    expect(name(255)).toBe(true);
    expect(name(256)).toBe(false);
    expect(name(0)).toBe(false);
  });

  test("a size is from 0 to 20 MiB", () => {
    const size = (value: number) =>
      accepts(attachmentsUploadParamsSchema, { ...upload, size: value });
    expect(maxFileBytes).toBe(20 * 1024 * 1024);
    expect(size(maxFileBytes)).toBe(true);
    expect(size(maxFileBytes + 1)).toBe(false);
    expect(size(0)).toBe(true);
    expect(size(-1)).toBe(false);
    expect(size(1.5)).toBe(false);
  });

  test("a transfer is from 1 to 4,294,967,295", () => {
    const transfer = (value: number) =>
      accepts(attachmentsUploadParamsSchema, { ...upload, transfer: value });
    expect(transfer(1)).toBe(true);
    expect(transfer(maxTransfer)).toBe(true);
    expect(transfer(0)).toBe(false);
    expect(transfer(maxTransfer + 1)).toBe(false);
  });

  test("an attachment's id has 1 to 64 ASCII letters, digits and hyphens, and a media type is an image's or null", () => {
    const attachment = { id: "a-1", kind: "file", name: "n", size: 1, mediaType: null };
    expect(accepts(attachmentSchema, attachment)).toBe(true);
    expect(accepts(attachmentSchema, { ...attachment, id: "a".repeat(64) })).toBe(true);
    expect(accepts(attachmentSchema, { ...attachment, id: "a".repeat(65) })).toBe(false);
    expect(accepts(attachmentSchema, { ...attachment, id: "a_b" })).toBe(false);
    expect(accepts(attachmentSchema, { ...attachment, mediaType: "image/bmp" })).toBe(false);
    expect(accepts(attachmentSchema, { ...attachment, kind: "video" })).toBe(false);
  });
});

describe("sessions.send with attachments", () => {
  const send = (fields: Record<string, unknown>) =>
    accepts(sessionsSendParamsSchema, { session, ...fields });

  test("takes 0 to 10 attachments", () => {
    expect(send({ text: "x", attachments: ids(maxMessageAttachments) })).toBe(true);
    expect(send({ text: "x", attachments: ids(maxMessageAttachments + 1) })).toBe(false);
    expect(send({ text: "x", attachments: [] })).toBe(true);
    expect(send({ text: "x", attachments: ["a b"] })).toBe(false);
  });

  test("a text is empty or white space only with an attachment", () => {
    expect(send({ text: "" })).toBe(false);
    expect(send({ text: " \n" })).toBe(false);
    expect(send({ text: "", attachments: [] })).toBe(false);
    expect(send({ text: "", attachments: ["a"] })).toBe(true);
    expect(send({ text: " \n", attachments: ["a"] })).toBe(true);
  });

  test("a text is at most 100,000 characters even with an attachment", () => {
    expect(send({ text: "🐋".repeat(100_000), attachments: ["a"] })).toBe(true);
    expect(send({ text: "🐋".repeat(100_001), attachments: ["a"] })).toBe(false);
  });

  test("the examples send attachments, and send them with empty text", () => {
    const sent = methodExamples["sessions.send"].params.map((params) =>
      sessionsSendParamsSchema.parse(params),
    );
    expect(sent.some((params) => (params.attachments?.length ?? 0) > 1)).toBe(true);
    expect(sent.some((params) => params.text === "" && params.attachments?.length)).toBe(true);
  });
});

describe("a user item and a queue entry with attachments", () => {
  const attachment = { id: "a1", kind: "image", name: "n.png", size: 3, mediaType: "image/png" };
  const entry = { id: "e1", kind: "follow-up", text: "x", at: 1 };

  test("without attachments they still parse, and have none", () => {
    expect(itemContentSchema.parse({ kind: "user", text: "hi" })).toEqual({
      kind: "user",
      text: "hi",
    });
    expect(queueEntrySchema.parse(entry)).toEqual(entry);
  });

  test("with attachments they keep them, up to 10", () => {
    const list = (count: number) => Array.from({ length: count }, () => attachment);
    expect(itemContentSchema.parse({ kind: "user", text: "", attachments: [attachment] })).toEqual({
      kind: "user",
      text: "",
      attachments: [attachment],
    });
    expect(accepts(queueEntrySchema, { ...entry, attachments: list(10) })).toBe(true);
    expect(accepts(queueEntrySchema, { ...entry, attachments: list(11) })).toBe(false);
    expect(accepts(itemContentSchema, { kind: "user", text: "x", attachments: list(11) })).toBe(
      false,
    );
  });

  test("a queue entry's text is empty only with attachments", () => {
    expect(accepts(queueEntrySchema, { ...entry, text: "" })).toBe(false);
    expect(accepts(queueEntrySchema, { ...entry, text: " ", attachments: [attachment] })).toBe(
      true,
    );
  });

  test("the examples hold a user item and a queue entry with attachments", () => {
    const users = itemExamples.filter(
      (item) => (item as { kind: string }).kind === "user" && "attachments" in (item as object),
    );
    expect(users.length).toBeGreaterThan(0);
    const entries = methodExamples["sessions.queue"].result.flatMap(
      (result) => (result as { entries: object[] }).entries,
    );
    expect(entries.some((value) => "attachments" in value)).toBe(true);
  });
});
