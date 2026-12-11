import type { Socket } from "node:net";
import { describe, expect, test } from "vite-plus/test";
import { maxTotalUnsentBytes, maxUnsentBytes, Output, outputChunkBytes } from "./connections.ts";

/** A socket that records its writes and holds them all as unsent until the test says. */
function fakeSocket() {
  const writes: Buffer[] = [];
  const socket = {
    destroyed: false,
    paused: false,
    writableLength: 0,
    writableNeedDrain: false,
    write(bytes: Uint8Array) {
      writes.push(Buffer.from(bytes));
      socket.writableLength += bytes.length;
      return true;
    },
    pause() {
      socket.paused = true;
    },
  };
  return { socket, writes, output: new Output(socket as unknown as Socket) };
}

/** Lets the turn of the event loop end, so that joined writes go out. */
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe("output", () => {
  test("what is written in one turn of the event loop goes out as one write, in order", async () => {
    const { writes, output } = fakeSocket();
    output.write(Buffer.from("one,"));
    output.write(Buffer.from("two,"));
    output.write(Buffer.from("three"));
    expect(writes).toEqual([]);
    expect(output.unsent).toBe(13);
    await nextTurn();
    expect(writes.map(String)).toEqual(["one,two,three"]);
    expect(output.unsent).toBe(13);
    output.write(Buffer.from("four"));
    await nextTurn();
    expect(writes.map(String)).toEqual(["one,two,three", "four"]);
  });

  test("a flush writes what waits at once, and reading stops past 1 MiB unsent", () => {
    const { socket, writes, output } = fakeSocket();
    output.write(new Uint8Array(maxUnsentBytes));
    output.flush();
    expect(writes).toHaveLength(1);
    expect(socket.paused).toBe(false);
    output.write(new Uint8Array(1));
    output.flush();
    expect(socket.paused).toBe(true);
  });

  test("while the socket waits to drain, output waits in pieces of 64 KiB and goes out on the drain", async () => {
    const { socket, writes, output } = fakeSocket();
    socket.writableNeedDrain = true;
    const message = new Uint8Array(1024).fill(1);
    for (let index = 0; index < 200; index++) {
      output.write(message);
      if (index % 10 === 9) await nextTurn();
    }
    expect(writes).toEqual([]);
    expect(output.unsent).toBe(200 * 1024);
    socket.writableNeedDrain = false;
    output.flush();
    expect(writes.map((chunk) => chunk.length)).toEqual([
      outputChunkBytes,
      outputChunkBytes,
      outputChunkBytes,
      200 * 1024 - 3 * outputChunkBytes,
    ]);
    expect(Buffer.concat(writes).equals(Buffer.alloc(200 * 1024, 1))).toBe(true);
  });

  test("a forced flush writes at once, even while the socket waits to drain", () => {
    const { socket, writes, output } = fakeSocket();
    socket.writableNeedDrain = true;
    output.write(Buffer.from("bye"));
    output.flush(true);
    expect(writes.map(String)).toEqual(["bye"]);
  });

  test("dropped output is not written, and nothing is written to a destroyed socket", async () => {
    const { socket, writes, output } = fakeSocket();
    output.write(Buffer.from("lost"));
    output.drop();
    expect(output.unsent).toBe(0);
    socket.destroyed = true;
    output.write(Buffer.from("late"));
    await nextTurn();
    expect(writes).toEqual([]);
    expect(output.unsent).toBe(0);
  });

  test("the total limit is 256 MiB", () => {
    expect(maxTotalUnsentBytes).toBe(256 * 1024 * 1024);
  });
});
