import { connect } from "node:net";
import type { Duplex } from "node:stream";
import {
  ForwardStreams,
  MessageReader,
  encodeMessage,
  preamble,
  protocolMajor,
} from "@whaleshark/protocol";
import { socketEndpoint } from "../browser/endpoint.ts";

export function attach(channel: Duplex, ports: number[], drop: () => void) {
  const session = "fixture";
  let pings = 0;
  let negotiated = false;
  function write(bytes: Uint8Array) {
    streams.written(bytes.length);
    channel.write(bytes, () => streams.drained());
  }
  const streams = new ForwardStreams({
    write,
    schedule: (work) => setImmediate(work),
    unsentBytes: () => channel.writableLength,
    cut: drop,
    onOpen(open, request) {
      if (open.type !== "open" || open.session !== session || !ports.includes(open.port))
        return request.refuse("invalid_params");
      const socket = connect({ host: "127.0.0.1", port: open.port, allowHalfOpen: true });
      request.signal.addEventListener("abort", () => socket.destroy(), { once: true });
      socket.on("error", () => request.reset());
      socket.on("connect", () =>
        request.accept(
          socketEndpoint(
            socket,
            () => !request.signal.aborted,
            () => request.reset(),
            () => {},
          ),
        ),
      );
    },
  });
  const reader = new MessageReader({ onStream: (frame) => negotiated && streams.receive(frame) });
  channel.on("close", () => streams.close());
  channel.on("data", (chunk: Buffer) => {
    reader.push(chunk);
    for (let item = reader.next(); item; item = reader.next()) {
      if (item.kind !== "message") return drop();
      const message = item.message;
      if (message.type === "hello") {
        reader.helloAccepted();
        negotiated = message.features.includes("portForwardStreams");
        continue;
      }
      if (message.type !== "request" || !negotiated) return drop();
      if (message.method === "ping" && ++pings === 3) return drop();
      if (message.method !== "ping" && message.method !== "directory.subscribe") return drop();
      const result =
        message.method === "ping"
          ? {}
          : {
              epoch: "test",
              seq: 1,
              reset: true,
              entities: [
                {
                  kind: "settings",
                  id: "machine",
                  seq: 1,
                  data: {
                    defaultPermissionMode: "full-access",
                    defaultProjectTrust: "ask",
                    allowPortForwardStreams: true,
                  },
                },
                {
                  kind: "session",
                  id: session,
                  seq: 1,
                  data: {
                    agent: "fake",
                    project: "p",
                    title: "fixture",
                    state: "idle",
                    created: 1,
                    lastActivity: 1,
                  },
                },
              ],
            };
      write(encodeMessage({ type: "reply", id: message.id, result }));
    }
  });
  channel.write("WHALESHARK-ATTACH 1 ok\n");
  write(preamble);
  write(
    encodeMessage({
      type: "hello",
      protocol: protocolMajor,
      features: ["portForwardStreams"],
      app: { name: "test", version: "1.0.0" },
    }),
  );
}
