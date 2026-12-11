import type { MessageType } from "./messages.ts";
import type { MethodName } from "./methods.ts";

/**
 * Example messages, as the JSON a peer sends. The tests parse each one against its schema, and the
 * Kotlin parser's fixtures are generated from them. Each example is valid. Keep at least one per
 * message type and per method, and add examples when a schema grows.
 */
export const messageExamples: Record<MessageType, readonly unknown[]> = {
  hello: [
    {
      type: "hello",
      protocol: 1,
      features: [],
      app: { name: "whaleshark-server", version: "0.0.0" },
    },
    {
      type: "hello",
      protocol: 1,
      features: ["terminal.frames", "files.transfer"],
      app: { name: "whaleshark-desktop", version: "0.0.1-dev+b4e2c1" },
    },
  ],
  request: [
    { type: "request", id: 0, method: "ping", params: {} },
    { type: "request", id: 9007199254740991, method: "ping" },
  ],
  reply: [
    { type: "reply", id: 0, result: {} },
    {
      type: "reply",
      id: 42,
      error: { code: "unknown_method", message: "The server has no method called directory.list" },
    },
    {
      type: "reply",
      id: 43,
      error: {
        code: "invalid_params",
        message: "Invalid params for ping at params: expected an object",
      },
    },
    {
      type: "reply",
      id: 44,
      error: { code: "internal", message: "The method failed in the server" },
    },
  ],
  event: [{ type: "event", name: "directory.changed", data: { sequence: 12 } }],
  bye: [
    {
      type: "bye",
      reason: "incompatible",
      message: "The server speaks protocol 1, and this client speaks protocol 2",
    },
    {
      type: "bye",
      reason: "protocol_error",
      message: "A frame of 70000 bytes is over the limit of 65536 bytes",
    },
    { type: "bye", reason: "hello_timeout", message: "No hello arrived within 30 seconds" },
    { type: "bye", reason: "busy", message: "The server already has 256 connections" },
    { type: "bye", reason: "stopping", message: "The server is stopping" },
  ],
};

/** Example params and results of each method in the method table. */
export const methodExamples: Record<
  MethodName,
  { params: readonly unknown[]; result: readonly unknown[] }
> = {
  ping: { params: [{}], result: [{}] },
};
