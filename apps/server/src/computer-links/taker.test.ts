import { z } from "zod";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { linksSocketName, memberGreeting } from "../hub/program.ts";
import { TestClock } from "../test-sessions.ts";
import { maxLinesPerMinute, Taker } from "./taker.ts";
import { linkVersion, maxLinkLineBytes, silentMs, type News } from "./wire.ts";

const lineId = "a".repeat(32);
let folder: string;
let clock: TestClock;
let taker: Taker;
let isAllowed: boolean;
let moves: boolean;
let news: News[];
let left: string[];
let told: [string, unknown[]][];
let addresses: { address: string; port: number }[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "links-"));
  clock = new TestClock();
  isAllowed = true;
  moves = false;
  news = [];
  left = [];
  told = [];
  addresses = [];
  taker = new Taker({
    dataDir: folder,
    ready: () => moves,
    move: async (computer, stream) => {
      await stream.read(z.literal("start"));
      for await (const bytes of stream.blocks(4)) await stream.write(bytes);
      await stream.send(computer);
    },
    clock,
    log: () => {},
    computerOf: (line) => (isAllowed && line === lineId ? "lamp" : undefined),
    seen: () => {},
    addresses: async () => addresses,
    ended: (computer) => left.push(computer),
    run: async () => ({ text: "{}" }),
    modes: (computer, claims) => told.push([computer, claims]),
    all: () => news,
  });
  await taker.open(true);
});

afterEach(async () => {
  await taker.open(false);
  rmSync(folder, { recursive: true, force: true });
});

async function call(line = lineId) {
  const socket = connect(join(folder, linksSocketName));
  let got = "";
  let isClosed = false;
  socket.on("error", () => {});
  socket.on("data", (chunk: Buffer) => (got += chunk.toString()));
  socket.once("close", () => (isClosed = true));
  await once(socket, "connect");
  socket.write(memberGreeting(line));
  return {
    say: (text: string) => socket.write(text),
    got: () => got,
    closes: () => expect.poll(() => isClosed).toBe(true),
  };
}

const open = '{"is":"open","link":1}\n';

test("a line that nobody knows is closed without a word", async () => {
  const stranger = await call("b".repeat(32));
  stranger.say('{"link":1}\n');
  await stranger.closes();
  expect(stranger.got()).toBe("");
});

test("a later version of the other computer gets the version that both know", async () => {
  const lamp = await call();
  lamp.say('{"link":9,"new":true}\n{"do":"here"}\n');
  await expect
    .poll(lamp.got)
    .toBe(`{"is":"open","link":${linkVersion}}\n{"is":"told","count":0}\n{"is":"here"}\n`);
});

test("a slower reader receives all the reports before the inventory ends", async () => {
  news = Array.from({ length: 201 }, (_, index) => ({
    session: String(index),
    starter: "parent",
    title: "Job",
    state: "done",
    agent: "test",
    mode: "ask",
    hops: 0,
    at: 1,
    report: "x".repeat(8000),
  }));
  const lamp = await call();
  lamp.say('{"link":2}\n');
  await expect.poll(() => lamp.got().endsWith('{"is":"told","count":201}\n')).toBe(true);
  expect(lamp.got().split('"is":"news"')).toHaveLength(202);
});

test("an earlier version of the other computer hears nothing that it does not know", async () => {
  const lamp = await call();
  lamp.say('{"link":1}\n{"do":"here"}\n');
  await expect.poll(lamp.got).toBe(`${open}{"is":"here"}\n`);
});

test("a computer says what its sessions may do now", async () => {
  const lamp = await call();
  lamp.say('{"link":3}\n{"do":"modes","claims":[{"session":"s"}]}\n{"do":"here"}\n');
  await expect.poll(lamp.got).toContain('{"is":"here"}');
  expect(told).toEqual([["lamp", [{ session: "s" }]]]);
});

test.each([
  ["something else first", "hello\n"],
  ["an unknown word", '{"link":1}\n{"do":"start"}\n'],
  ["a line without an end", "x".repeat(maxLinkLineBytes + 1)],
  ["too many lines", `{"link":1}\n${'{"do":"here"}\n'.repeat(maxLinesPerMinute)}`],
])("%s ends the line", async (_name, text) => {
  const lamp = await call();
  lamp.say(text);
  await lamp.closes();
  expect(taker.isHere("lamp")).toBe(false);
});

test("a link that ended takes no further word, also on a line that is open", async () => {
  const lamp = await call();
  lamp.say('{"link":1}\n');
  await expect.poll(lamp.got).toBe(open);
  isAllowed = false;
  lamp.say('{"do":"here"}\n');
  await lamp.closes();
  expect(lamp.got()).toBe(open);
});

test("a computer hears that the link was ended, and one that ends it is heard", async () => {
  const lamp = await call();
  lamp.say('{"link":1}\n');
  await expect.poll(lamp.got).toBe(open);
  taker.remove("lamp");
  await lamp.closes();
  expect(lamp.got()).toBe(`${open}{"is":"ended"}\n`);
  expect(left).toEqual([]);

  const again = await call();
  again.say('{"link":1}\n{"do":"end"}\n');
  await again.closes();
  expect(left).toEqual(["lamp"]);
});

test("a computer that is silent for long is gone", async () => {
  const lamp = await call();
  lamp.say('{"link":1}\n');
  await expect.poll(lamp.got).toBe(open);
  clock.advance(silentMs);
  await lamp.closes();
});

test("a computer hears where this one can be reached, and again only once that changed", async () => {
  const at = (address: string) => `{"is":"at","addresses":[{"address":"${address}","port":22}]}\n`;
  addresses = [{ address: "192.0.2.4", port: 22 }];
  const lamp = await call();
  lamp.say('{"link":1}\n');
  await expect.poll(lamp.got).toBe(open + at("192.0.2.4"));
  lamp.say('{"do":"here"}\n');
  await expect.poll(lamp.got).toBe(`${open}${at("192.0.2.4")}{"is":"here"}\n`);
  addresses = [{ address: "192.0.2.9", port: 22 }];
  lamp.say('{"do":"here"}\n');
  await expect.poll(lamp.got).toContain(at("192.0.2.9"));
});

test("a separate move connection leaves the work connection open", async () => {
  moves = true;
  const work = await call();
  work.say('{"link":3}\n');
  await expect.poll(work.got).toContain('"moves":true');
  const move = await call();
  move.say('M"start"\n4\na\nbc');
  await expect.poll(move.got).toBe('a\nbc"lamp"\n');
  await move.closes();
  work.say('{"do":"here"}\n');
  await expect.poll(work.got).toContain('"here","moves":true');
  const second = await call();
  second.say('M"start"\n4\na');
  await expect.poll(second.got).toBe("a");
  taker.remove("lamp");
  await second.closes();
  await work.closes();
});
