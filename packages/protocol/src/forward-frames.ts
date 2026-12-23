import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import {
  encodeFrame,
  frameKind,
  maxStreamControlBody,
  maxStreamDataBody,
  type Frame,
} from "./frame.ts";

export const maxStream = 0xffff_ffff;
export const streamWindow = 64 * 1024;
export const maxStreamData = maxStreamDataBody - 4;
/** Where that SSH server listens, on the loopback address of its own computer. */
export const phoneSshPort = 28223;
export const forwardingDisabledMessage = "Port forwarding is turned off on this connection.";

const stream = z.int().min(1).max(maxStream);
const open = z.strictObject({
  type: z.literal("open"),
  stream,
  session: entityIdSchema,
  port: z.int().min(1).max(65535),
});
/** Leads to the SSH server that Whaleshark set up for phones, and to no other port. */
const openPhones = z.strictObject({ type: z.literal("open-phones"), stream });
const result = z.strictObject({
  type: z.literal("result"),
  stream,
  code: z.enum([
    "ok",
    "invalid_params",
    "not_found",
    "session_archived",
    "forwarding_disabled",
    "limit_reached",
    "connect_failed",
    "timed_out",
  ]),
});
const control = z.discriminatedUnion("type", [
  open,
  openPhones,
  result,
  z.strictObject({ type: z.literal("credit"), stream, bytes: z.int().min(1).max(streamWindow) }),
  z.strictObject({ type: z.literal("end"), stream }),
  z.strictObject({ type: z.literal("reset"), stream }),
]);

export type StreamOpen = z.output<typeof open> | z.output<typeof openPhones>;
export type StreamResult = z.output<typeof result>["code"];
export type StreamControl = z.output<typeof control>;
export type StreamFrame =
  | StreamControl
  | { type: "data"; stream: number; data: Uint8Array }
  | { type: "invalid"; stream: number }
  | { type: "invalid_open"; stream: number };

export function encodeStreamControl(value: StreamControl): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(control.parse(value)));
  return encodeFrame(frameKind.streamControl, body, maxStreamControlBody + 1);
}

export function encodeStreamData(id: number, data: Uint8Array): Uint8Array {
  if (!stream.safeParse(id).success || !data.length || data.length > maxStreamData)
    throw new RangeError("Invalid stream data");
  const body = new Uint8Array(4 + data.length);
  new DataView(body.buffer).setUint32(0, id);
  body.set(data, 4);
  return encodeFrame(frameKind.streamData, body);
}

const decoder = new TextDecoder("utf-8", { fatal: true });
const envelope = z.object({ stream, type: z.unknown().optional() });

/** Undefined means the frame cannot be attributed to a stream. */
export function decodeStreamFrame({ kind, body }: Frame): StreamFrame | undefined {
  if (kind === frameKind.streamData) {
    if (body.length < 5 || body.length > maxStreamDataBody) return;
    const id = new DataView(body.buffer, body.byteOffset).getUint32(0);
    if (id) return { type: "data", stream: id, data: body.subarray(4) };
    return;
  }
  if (kind !== frameKind.streamControl || body.length > maxStreamControlBody) return;
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(body));
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error;
    return;
  }
  const parsed = control.safeParse(value);
  if (parsed.success) return parsed.data;
  const header = envelope.safeParse(value);
  if (!header.success) return;
  return {
    type:
      header.data.type === "open" || header.data.type === "open-phones"
        ? "invalid_open"
        : "invalid",
    stream: header.data.stream,
  };
}
