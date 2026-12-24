import { maxGuestSuggestionLength } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { answerSchema } from "../answers.ts";
import {
  BadFrame,
  controlFrame,
  dataFrame,
  Frames,
  maxAnswerBytes,
  maxPieceBytes,
  maxSuggestionLength,
} from "./wire.ts";

function reader() {
  const seen: unknown[] = [];
  const frames = new Frames(
    {
      control: (message) => seen.push(message),
      data: (connection, bytes) => seen.push([connection, bytes.toString("latin1")]),
    },
    maxAnswerBytes,
  );
  return { frames, seen };
}

test("frames arrive whole however the pipe cuts them", () => {
  const all = Buffer.concat([
    controlFrame({ kind: "pong", n: 7 }),
    dataFrame(3, Buffer.from("GET / é", "latin1")),
    controlFrame({ kind: "up" }),
  ]);
  for (const size of [1, 2, 5, 11, all.length]) {
    const { frames, seen } = reader();
    for (let at = 0; at < all.length; at += size) frames.feed(all.subarray(at, at + size));
    expect(seen).toEqual([{ kind: "pong", n: 7 }, [3, "GET / é"], { kind: "up" }]);
  }
});

const head = (length: number, kind: number, rest: Uint8Array = Buffer.alloc(0)) => {
  const bytes = Buffer.alloc(5);
  bytes.writeUInt32BE(length, 0);
  bytes[4] = kind;
  return Buffer.concat([bytes, rest]);
};

test.each([
  ["a length of nothing", head(0, 1)],
  ["a length past every limit", head(2 ** 32 - 1, 1)],
  ["a message past its limit", head(maxAnswerBytes + 2, 1, Buffer.alloc(maxAnswerBytes + 1, 32))],
  ["a piece past its limit", dataFrame(1, Buffer.alloc(maxPieceBytes + 1))],
  ["a piece of nothing", dataFrame(1, Buffer.alloc(0))],
  ["a kind that nobody knows", head(3, 9, Buffer.alloc(2))],
  ["a message that is not JSON", head(4, 1, Buffer.from("{a:"))],
])("%s is refused before it is held", (_name, bytes) => {
  expect(() => reader().frames.feed(bytes)).toThrow(BadFrame);
});

const link = "AAAAAAAAAAAAAAAA";
const cookie = `${"A".repeat(43)}=`;

test.each([
  { kind: "opened", link, cookie },
  { kind: "watching", link, count: 3 },
  { kind: "suggestion", link, text: "🐋".repeat(maxSuggestionLength) },
  { kind: "close", connection: 1 },
])("$kind with exactly its fields is taken", (answer) => {
  expect(answerSchema.safeParse(answer).success).toBe(true);
});

test.each([
  null,
  [],
  "up",
  { kind: "run", command: "id" },
  { kind: "up", more: 1 },
  { kind: "opened", link, cookie: "short" },
  { kind: "opened", link: "../../etc/passwd", cookie },
  { kind: "watching", link, count: 4 },
  { kind: "watching", link, count: -1 },
  { kind: "watching", link, count: 1.5 },
  { kind: "suggestion", link, text: "" },
  { kind: "suggestion", link, text: "a".repeat(maxSuggestionLength + 1) },
  { kind: "suggestion", link, text: "a", session: "s" },
  { kind: "refused", count: 1e9 },
  { kind: "close", connection: "1" },
  { kind: "ready", pid: 1 },
  { kind: "ready", pid: -1 },
])("the program cannot say %j", (answer) => {
  expect(answerSchema.safeParse(answer).success).toBe(false);
});

test("the program and the protocol agree on the length of a suggestion", () => {
  expect(maxSuggestionLength).toBe(maxGuestSuggestionLength);
});
