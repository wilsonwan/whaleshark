import { encodeDataFrame } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { loggedStrayFrames } from "../connection.ts";
import type { Handlers } from "../methods.ts";
import { setupConnection, setupHandlers } from "../test-connection.ts";

const peer = '; the client is "test-client" version "1.0.0" on protocol 1';

/** Handlers whose `ping` opens transfer 5 and writes to it once its reply is written. */
function transferring(ended: () => void) {
  const opened: boolean[] = [];
  const handlers: Handlers = {
    ...setupHandlers(),
    ping: (_params, call) => {
      opened.push(call.transfers.open(5, ended));
      call.afterReply(() => call.transfers.write(5, Uint8Array.of(1, 2, 3)));
      return {};
    },
  };
  return { handlers, opened };
}

describe("a connection's data transfers", () => {
  test("a transfer's data frames follow the reply, a number is open once, and a closed one sends nothing", () => {
    let ended = 0;
    const { handlers, opened } = transferring(() => ended++);
    const { connection, sent, data, hello, request } = setupConnection({ handlers });
    hello();
    request(1, "ping");
    expect(sent.at(-1)).toEqual({ type: "reply", id: 1, result: {} });
    expect(data).toEqual([{ transfer: 5, bytes: Uint8Array.of(1, 2, 3), after: sent.length }]);
    request(2, "ping");
    expect(opened).toEqual([true, false]);
    expect(data).toHaveLength(2);

    connection.closed();
    expect(ended).toBe(1);
    request(3, "ping");
    expect(data).toHaveLength(2);
  });

  test("data frames from the client on its open transfers are skipped, with the first 10 logged and the rest counted", () => {
    let ended = 0;
    const { handlers } = transferring(() => ended++);
    const { connection, logs, hello, request } = setupConnection({ handlers });
    hello();
    request(1, "ping");
    for (let i = 0; i < loggedStrayFrames + 3; i++) {
      connection.receive(encodeDataFrame(5, Uint8Array.of(i)));
    }
    connection.receive(encodeDataFrame(6, Uint8Array.of(0)));
    expect(logs).toEqual(
      Array.from(
        { length: loggedStrayFrames },
        () => `Skipped a data frame from the client on its transfer 5${peer}`,
      ),
    );
    expect(loggedStrayFrames).toBe(10);
    request(2, "ping");
    connection.closed();
    expect(logs.slice(loggedStrayFrames)).toEqual([
      `Skipped 3 more data frames from the client on its transfers${peer}`,
    ]);
    expect(ended).toBe(1);
  });
});
