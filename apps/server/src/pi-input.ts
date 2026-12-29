import { constants, closeSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  imageMediaTypes,
  maxAttachmentNameLength,
  maxFileBytes,
  maxImageBytes,
  maxMessageAttachments,
  maxMessageAttachmentBytes,
} from "@whaleshark/protocol";
import { fitsPrompt } from "./handover.ts";
import type { AdapterAttachment, RestartContext } from "./adapter.ts";
import { jsonBytes } from "./item-size.ts";
import { maxLine } from "./pi-rpc.ts";

const unreadable = "Pi could not read a message attachment.";
const tooLarge = "These images are too large to send together. Try fewer or smaller images.";

function read({ path, size, kind }: AdapterAttachment) {
  let fd: number | undefined;
  try {
    if (realpathSync.native(path) !== path) throw new Error(unreadable);
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== size) throw new Error(unreadable);
    if (kind === "file") return "";
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const length = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!length) break;
      offset += length;
    }
    if (offset !== size) throw new Error(unreadable);
    return bytes.toString("base64", 0, offset);
  } catch {
    throw new Error(unreadable);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function piInput(
  id: string,
  type: "prompt" | "steer",
  text: string,
  attachments: readonly AdapterAttachment[],
  supportsImages: boolean,
  restartContext?: RestartContext,
) {
  if (
    attachments.length > maxMessageAttachments ||
    !fitsPrompt(text, type === "steer", restartContext)
  )
    throw new Error(unreadable);
  const lines = text ? [text] : [];
  const images: { type: "image"; data: string; mimeType: string }[] = [];
  let size = 0;
  let encoded = 0;
  for (const attachment of attachments) {
    const { kind, path, name, mediaType, size: bytes } = attachment;
    size += bytes;
    if (
      !isAbsolute(path) ||
      !name ||
      Array.from(name).length > maxAttachmentNameLength ||
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      size > maxMessageAttachmentBytes
    )
      throw new Error(unreadable);
    if (kind === "file" && mediaType === null && bytes <= maxFileBytes)
      lines.push(`Attached file: ${path}`);
    else if (
      kind === "image" &&
      mediaType &&
      imageMediaTypes.some((type) => type === mediaType) &&
      bytes <= maxImageBytes
    ) {
      if (!supportsImages) throw new Error("The model this Pi session uses does not take images.");
      images.push({ type: "image", data: "", mimeType: mediaType });
      encoded += 4 * Math.ceil(bytes / 3);
    } else throw new Error(unreadable);
  }
  const input = { message: lines.join("\n"), ...(images.length && { images }) };
  if (jsonBytes({ id, type, ...input }) + encoded > maxLine) throw new Error(tooLarge);
  let index = 0;
  for (const attachment of attachments) {
    const data = read(attachment);
    if (attachment.kind === "image") images[index++]!.data = data;
  }
  return input;
}
