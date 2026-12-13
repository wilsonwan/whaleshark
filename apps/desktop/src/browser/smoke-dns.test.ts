import { once } from "node:events";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { checkDnsLog, observeDnsQuery } from "./smoke-dns";

const name = "0123456789abcdef.test";
const header = Buffer.from("000001000001000000000001", "hex");
const question = Buffer.from("\x100123456789abcdef\x04test\0\x00\x01\x00\x01", "ascii");

async function deliver(...chunks: Buffer[]) {
  const body = new PassThrough();
  const matched = vi.fn();
  observeDnsQuery(body, name, matched);
  const ended = once(body, "end");
  for (const chunk of chunks) body.write(chunk);
  body.end();
  await ended;
  return matched;
}

test("the hinted question can arrive in pieces with padding after it", async () => {
  const matched = await deliver(
    header,
    question.subarray(0, 3),
    question.subarray(3),
    Buffer.alloc(80),
  );
  expect(matched).toHaveBeenCalledExactlyOnceWith();
});

test.each([
  ["a previous hint", header, Buffer.from("\x10fedcba9876543210\x04test\0\x00\x01\x00\x01")],
  [
    "a resolver probe with the name outside its question",
    header,
    Buffer.concat([Buffer.from("\x03www\x07gstatic\x03com\0\x00\x01\x00\x01"), question]),
  ],
  [
    "a longer name",
    header,
    Buffer.concat([question.subarray(0, -5), Buffer.from("\x03com\0\x00\x01\x00\x01")]),
  ],
  ["a truncated question", header, question.subarray(0, -1)],
  ["a response", Buffer.from("000081000001000000000001", "hex"), question],
  ["no questions", Buffer.alloc(12), question],
] as const)("the control ignores %s", async (_, prefix, bytes) => {
  expect(await deliver(prefix, bytes)).not.toHaveBeenCalled();
});

test("a missing lookup fails the control and an observed lookup fails the guard", () => {
  const log = JSON.stringify({ host: "https://" + name + ":1234" });
  const message = "Expected DNS control lookup";
  expect(() => checkDnsLog("other.test", name, true, message)).toThrow(message);
  expect(() => checkDnsLog(log, name, false)).toThrow("Unexpected DNS lookup");
  checkDnsLog(log, name, true, message);
  checkDnsLog("other.test", name, false);
});
