import type { MessageType } from "./messages.ts";
import type { EventName, MethodName } from "./methods.ts";

const epoch = "q8Jm3vX2bN5tR7wY9zA1cQ";
const machine = (seq: number, name: string) => ({
  kind: "machine",
  id: "5f0c2a8e-7d41-4b6a-9e3c-1a2b3c4d5e6f",
  seq,
  data: { name },
});

/** Example params and results of `directory.subscribe`. */
const directorySubscribe = {
  params: [
    {},
    { cursor: { epoch, seq: 0 } },
    { cursor: { epoch, seq: 3 } },
    { cursor: { epoch: "an epoch from before a restart", seq: 9007199254740991 } },
  ],
  result: [
    // A reset: the client had no cursor, or one from another epoch or ahead of the server.
    { epoch, seq: 1, reset: true, entities: [machine(1, "workstation")] },
    // A catch-up: the machine was renamed after the client's cursor.
    { epoch, seq: 4, reset: false, entities: [machine(4, "workstation.lan")] },
    // A catch-up from the current cursor: nothing changed.
    { epoch, seq: 4, reset: false, entities: [] },
  ],
};

/** Example data of `directory.changed`. */
const directoryChanged = [
  { epoch, previous: 3, seq: 4, entities: [machine(4, "workstation.lan")] },
];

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
    ...directorySubscribe.params.map((params, index) => ({
      type: "request",
      id: 100 + index,
      method: "directory.subscribe",
      params,
    })),
  ],
  reply: [
    { type: "reply", id: 0, result: {} },
    ...directorySubscribe.result.map((result, index) => ({
      type: "reply",
      id: 100 + index,
      result,
    })),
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
    {
      type: "reply",
      id: 45,
      error: {
        code: "too_large",
        message: "The reply to directory.subscribe does not fit in one frame",
      },
    },
  ],
  event: directoryChanged.map((data) => ({ type: "event", name: "directory.changed", data })),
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
  "directory.subscribe": directorySubscribe,
};

/** Example data of each event in the event table. */
export const eventExamples: Record<EventName, readonly unknown[]> = {
  "directory.changed": directoryChanged,
};
