import { strict as assert } from "node:assert";
import type { Readable } from "node:stream";

export function observeDnsQuery(body: Readable, name: string, matched: () => void) {
  // Chromium posts a DNS message to the resolver. The first question follows
  // the 12-byte header and ends with the root label, type A and class IN.
  const labels = name.split(".").map((label) => String.fromCharCode(label.length) + label);
  const question = Buffer.concat([
    Buffer.from(labels.join(""), "ascii"),
    Buffer.from([0, 0, 1, 0, 1]),
  ]);
  const prefix = Buffer.alloc(12 + question.length);
  let used = 0;
  body.on("data", (chunk: Buffer) => {
    used += chunk.copy(prefix, used);
  });
  body.on("end", () => {
    if (
      used === prefix.length &&
      !(prefix[2] & 0x80) &&
      prefix.readUInt16BE(4) === 1 &&
      prefix.subarray(12).equals(question)
    )
      matched();
  });
}

export function checkDnsLog(lookups: string, name: string, expected: boolean, message?: string) {
  assert.equal(lookups.includes(name), expected, message ?? "Unexpected DNS lookup for " + name);
}
