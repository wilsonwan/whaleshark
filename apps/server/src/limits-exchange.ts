import type { Writable } from "node:stream";
import { isObject } from "./acp-updates.ts";

export interface LimitsExchange {
  start: { method: string; params: object };
  query: { method: string; params: object };
  accepts: (result: unknown) => boolean;
  notification: string;
  acceptsNotification?: (params: unknown) => boolean;
  /** The notification may also come before the first reply or after the last one. */
  anyTime?: boolean;
}

function frame(id: number, request: LimitsExchange["start"]) {
  const body = JSON.stringify({ jsonrpc: "2.0", id, ...request });
  return Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

export function limitsExchange(exchange: LimitsExchange, input: Writable, maximum: number) {
  const start = frame(1, exchange.start);
  const query = frame(2, exchange.query);
  const failed = new Error("Invalid plan limits exchange");
  if (start.length + query.length > 4096) throw failed;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const buffer = Buffer.alloc(maximum);
  let offset = 0;
  let end = 0;
  let expected = 1;
  let reply: string | undefined;
  input.write(start);
  return {
    receive(chunk: Buffer) {
      if (reply !== undefined && exchange.anyTime) return;
      if (reply !== undefined || end + chunk.length > maximum) throw failed;
      chunk.copy(buffer, end);
      end += chunk.length;
      while (offset < end) {
        const bytes = buffer.subarray(offset, end);
        const split = bytes.indexOf("\r\n\r\n", 0, "latin1");
        if (split < 0) {
          if (bytes.length > `Content-Length: ${maximum}\r\n\r`.length) throw failed;
          return;
        }
        const match = /^Content-Length: ([1-9]\d*)$/u.exec(bytes.toString("latin1", 0, split));
        if (!match) throw failed;
        const size = split + 4 + Number(match[1]);
        if (offset + size > maximum) throw failed;
        if (size > bytes.length) return;
        const body = decoder.decode(bytes.subarray(split + 4, size));
        const message: unknown = JSON.parse(body);
        bytes.fill(0, 0, size);
        offset += size;
        if (!isObject(message) || message.jsonrpc !== "2.0" || "error" in message) throw failed;
        if ("method" in message) {
          if (
            (expected !== 2 && !exchange.anyTime) ||
            "id" in message ||
            "result" in message ||
            message.method !== exchange.notification ||
            exchange.acceptsNotification?.(message.params) === false
          )
            throw failed;
          continue;
        }
        const more = offset !== end;
        if (message.id !== expected || !("result" in message) || (more && !exchange.anyTime))
          throw failed;
        if (expected === 1) {
          if (!exchange.accepts(message.result)) throw failed;
          expected = 2;
          input.write(query);
        } else {
          reply = body;
          input.end();
          return;
        }
      }
    },
    finish() {
      if (reply === undefined) throw failed;
      return reply;
    },
  };
}
