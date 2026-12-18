import type { AttachmentKind, AudioMediaType, ImageMediaType } from "@whaleshark/protocol";

const anyByte = null;

const signatures: readonly { mediaType: ImageMediaType; bytes: readonly (number | null)[] }[] = [
  { mediaType: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mediaType: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { mediaType: "image/gif", bytes: [...ascii("GIF87a")] },
  { mediaType: "image/gif", bytes: [...ascii("GIF89a")] },
  {
    mediaType: "image/webp",
    bytes: [...ascii("RIFF"), anyByte, anyByte, anyByte, anyByte, ...ascii("WEBP")],
  },
];

/** The most leading bytes `kindOf` reads. */
export const signatureLength = Math.max(...signatures.map(({ bytes }) => bytes.length));

function ascii(text: string): number[] {
  return Array.from(Buffer.from(text, "latin1"));
}

/** The kind and media type of an attachment, from its first `signatureLength` bytes. A WAV file is a `file`: only an upload asked to be a recording is `audio`. */
export function kindOf(head: Uint8Array): {
  kind: AttachmentKind;
  mediaType: ImageMediaType | AudioMediaType | null;
} {
  const match = signatures.find(
    ({ bytes }) =>
      head.length >= bytes.length &&
      bytes.every((byte, index) => byte === anyByte || head[index] === byte),
  );
  return match ? { kind: "image", mediaType: match.mediaType } : { kind: "file", mediaType: null };
}
