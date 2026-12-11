import type { AttachmentKind, ImageMediaType } from "@whaleshark/protocol";

/** The most leading bytes `kindOf` reads: enough for the longest signature, WebP's. */
export const signatureLength = 12;

/** `null` marks a byte that may hold any value. */
const signatures: readonly { mediaType: ImageMediaType; bytes: readonly (number | null)[] }[] = [
  { mediaType: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mediaType: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { mediaType: "image/gif", bytes: [...ascii("GIF87a")] },
  { mediaType: "image/gif", bytes: [...ascii("GIF89a")] },
  {
    mediaType: "image/webp",
    bytes: [...ascii("RIFF"), null, null, null, null, ...ascii("WEBP")],
  },
];

function ascii(text: string): number[] {
  return [...text].map((character) => character.charCodeAt(0));
}

/** The kind and media type of an attachment, from its first bytes, of which it reads at most 12. */
export function kindOf(head: Uint8Array): {
  kind: AttachmentKind;
  mediaType: ImageMediaType | null;
} {
  const match = signatures.find(
    ({ bytes }) =>
      head.length >= bytes.length &&
      bytes.every((byte, index) => byte === null || head[index] === byte),
  );
  return match ? { kind: "image", mediaType: match.mediaType } : { kind: "file", mediaType: null };
}
