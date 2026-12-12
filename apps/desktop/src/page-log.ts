import { strict as assert } from "node:assert";
import { readBounded } from "./bounded-file";

export const logLimit = 16 * 1024 * 1024;

export function namesInLog(path: string) {
  const log = JSON.parse(readBounded(path, logLimit - 1));
  const codes = new Set(
    Object.entries(log.constants.logEventTypes)
      .filter(([key]) => /^(DNS_|HOST_RESOLVER_)/.test(key))
      .map(([, code]) => code),
  );
  assert(codes.size && log.events.length);
  return log.events
    .filter((event: { type: number }) => codes.has(event.type))
    .map((event: unknown) => JSON.stringify(event))
    .join("\n");
}
