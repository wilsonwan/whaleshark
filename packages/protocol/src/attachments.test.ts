import { attachmentLimits, attachmentsUploadParamsSchema, uploadLimit } from "./attachments.ts";
import { describe, expect, test } from "vite-plus/test";
import { itemContentSchema } from "./timeline.ts";
import { queueEntrySchema, sessionsSendParamsSchema } from "./sessions.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";

const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("sessions.send with attachments", () => {
  const send = (fields: Record<string, unknown>) =>
    accepts(sessionsSendParamsSchema, { session, ...fields });

  test("a text is empty or white space only with an attachment", () => {
    expect(send({ text: "" })).toBe(false);
    expect(send({ text: " \n" })).toBe(false);
    expect(send({ text: "", attachments: [] })).toBe(false);
    expect(send({ text: "", attachments: ["a"] })).toBe(true);
    expect(send({ text: " \n", attachments: ["a"] })).toBe(true);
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

  test("a queue entry's text is empty only with attachments", () => {
    expect(accepts(queueEntrySchema, { ...entry, text: "" })).toBe(false);
    expect(accepts(queueEntrySchema, { ...entry, text: " ", attachments: [attachment] })).toBe(
      true,
    );
  });
});

test("large selections require both peers and recordings stay at five MiB", () => {
  const mib = 1024 * 1024;
  const large = ["large-attachments"];
  expect(attachmentLimits([])).toEqual({
    count: 10,
    imageBytes: 5 * mib,
    fileBytes: 20 * mib,
    messageBytes: 50 * mib,
  });
  expect(attachmentLimits(large)).toEqual({
    count: 100,
    imageBytes: 10 * mib,
    fileBytes: 50 * mib,
    messageBytes: 100 * mib,
  });
  expect(uploadLimit({ audio: true }, large)).toBe(5 * mib);
  expect(uploadLimit({ asFile: true }, large)).toBe(20 * mib);
  const request = { name: "clip", size: 50 * mib, transfer: 1 };
  expect(accepts(attachmentsUploadParamsSchema, request)).toBe(true);
  expect(accepts(attachmentsUploadParamsSchema, { ...request, size: request.size + 1 })).toBe(
    false,
  );
  const attachments = Array.from({ length: 100 }, (_, i) => String(i));
  expect(accepts(sessionsSendParamsSchema, { session, text: "", attachments })).toBe(true);
  attachments.push("extra");
  expect(accepts(sessionsSendParamsSchema, { session, text: "", attachments })).toBe(false);
});
