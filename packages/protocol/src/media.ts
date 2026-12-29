import { z } from "zod";
import { attachmentIdSchema } from "./attachments.ts";
import { entityIdSchema, missionIdSchema } from "./directory.ts";
import { fileVersionSchema } from "./files.ts";
import { gitPathSchema } from "./git.ts";
import { safeCount } from "./messages.ts";

export const mediaFeature = "media";
export const mediaPageBytes = 262144;

export const mediaMethods = {
  "media.read": {
    params: z.object({
      source: z.union([
        z.object({ session: entityIdSchema, path: gitPathSchema }),
        z.object({ attachment: attachmentIdSchema }),
        /** A file of a library, also a hidden one. Only to a server with `mission-library`. */
        z.object({ mission: missionIdSchema, file: missionIdSchema }),
      ]),
      version: fileVersionSchema.optional(),
      offset: safeCount(),
      length: safeCount().min(1).max(mediaPageBytes),
    }),
    result: z.object({
      version: fileVersionSchema,
      size: safeCount(),
      data: z.base64().max(4 * Math.ceil(mediaPageBytes / 3)),
    }),
  },
};

const types = new Map(
  Object.entries({
    mp3: "audio/mpeg",
    wav: "audio/wav",
    wave: "audio/wav",
    flac: "audio/flac",
    m4a: "audio/mp4",
    m4b: "audio/mp4",
    aac: "audio/aac",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    opus: "audio/ogg",
    weba: "audio/webm",
    aif: "audio/aiff",
    aiff: "audio/aiff",
    wma: "audio/x-ms-wma",
    amr: "audio/amr",
    mid: "audio/midi",
    midi: "audio/midi",
    caf: "audio/x-caf",
    ac3: "audio/ac3",
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    mkv: "video/x-matroska",
    ogv: "video/ogg",
    avi: "video/x-msvideo",
    mpg: "video/mpeg",
    mpeg: "video/mpeg",
    wmv: "video/x-ms-wmv",
    "3gp": "video/3gpp",
    flv: "video/x-flv",
    m2ts: "video/mp2t",
  }),
);

export function mediaTypeFor(name: string) {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? undefined : types.get(name.slice(dot + 1).toLowerCase());
}

export const mediaStreamSchema = z.object({
  source: mediaMethods["media.read"].params.shape.source,
  version: fileVersionSchema,
  size: safeCount(),
  name: z.string().min(1).max(4096),
});

export type MediaStreamInfo = z.output<typeof mediaStreamSchema>;
export type ReadPart = (offset: number, length: number) => Promise<Uint8Array<ArrayBuffer>>;

/** Serves the single byte range a player asks for, reading only as it consumes the response. */
export function mediaResponse(
  range: string | null,
  { size, name }: MediaStreamInfo,
  read: ReadPart,
) {
  const match = range?.match(/^bytes=(\d*)-(\d*)$/i);
  const start = match ? (match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))) : 0;
  const end = match?.[1] && match[2] ? Math.min(size, Number(match[2]) + 1) : size;
  if (range !== null && (!match || start >= end))
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  let offset = start;
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      async pull(controller) {
        if (offset < end) {
          const length = Math.min(mediaPageBytes, end - offset);
          const bytes = await read(offset, length);
          if (bytes.length !== length) throw new Error("The file changed.");
          controller.enqueue(bytes);
          offset += length;
        }
        if (offset === end) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    status: match ? 206 : 200,
    headers: {
      "Content-Type": mediaTypeFor(name) ?? "application/octet-stream",
      "Content-Length": String(end - start),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(match && { "Content-Range": `bytes ${start}-${end - 1}/${size}` }),
    },
  });
}
