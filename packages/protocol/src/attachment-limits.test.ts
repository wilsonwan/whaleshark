import { expect, test } from "vite-plus/test";
import * as limits from "./attachment-limits.ts";
import * as attachments from "./attachments.ts";

test("the attachment limits a preload reads are the ones the protocol checks", () => {
  expect(attachments.maxFileBytes).toBe(limits.maxFileBytes);
  expect(attachments.maxImageBytes).toBe(limits.maxImageBytes);
  expect(attachments.maxAudioBytes).toBe(limits.maxAudioBytes);
  expect(attachments.maxMessageAttachments).toBe(limits.maxMessageAttachments);
  expect(attachments.maxMessageAttachmentBytes).toBe(limits.maxMessageAttachmentBytes);
});
