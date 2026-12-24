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
