# @whaleshark/protocol

How a client and the Whaleshark server talk. This package is the one definition of the protocol: the stream, the frames and their limits, the messages, the method table, the version and the feature flags. The server and every client import it. A second implementation, such as the Android app's Kotlin parser, follows this file and is tested against the examples in `src/examples.ts`.

The package is TypeScript source with no build step. It imports no Node built-in module and runs unchanged in Node and in a browser. It holds no socket code: each app opens, reads and writes its own carrier.

## The stream

Each side of a connection sends a byte stream: the preamble, then frames. The stream is 8-bit clean binary, so its carrier must pass every byte through unchanged, such as a Unix socket or an SSH session without a terminal.

- **Preamble.** The 11 bytes of the ASCII text `WHALESHARK` followed by a line feed (`0x0A`). Each side sends it first. A receiver closes a stream that does not start with it, without a `bye`.
- **Frame.** A 4-byte unsigned big-endian length `N`, then `N` bytes: one byte for the frame's kind, then `N - 1` bytes of body.
- **Kinds.** Kind `0x01` is a message: its body is one JSON object as UTF-8 text, with no byte order mark. A receiver skips a frame of any other kind, whole, and keeps reading. A sender sends another kind only after both sides announced the feature flag that defines it. No other kind is defined yet.
- **Limits.** `N` is at least 1 and at most 16,777,216 (16 MiB). Until a peer's hello has been accepted, `N` is at most 65,536 (64 KiB). A receiver rejects a length out of bounds as soon as it has read the 4 bytes, without waiting for the body.

A receiver holds at most one incomplete frame per connection, and its memory grows with the bytes that have arrived, never with the length a header declares.

## Messages

Every message is a JSON object with a string `type`. Unknown fields are ignored and dropped.

| `type`    | Sent by                            | Fields                                                                                                                                                            |
| --------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`   | Both sides, as their first message | `protocol`: the major version, an integer. `features`: at most 256 flag names of 1 to 64 characters. `app`: `name` and `version`, strings of 1 to 100 characters. |
| `request` | The client                         | `id`: an integer from 0 to 2^53 - 1, chosen by the client. `method`: a method name. `params`: an object, optional, and an empty object when absent.               |
| `reply`   | The server                         | `id`: the request's `id`. Exactly one of `result`, an object, or `error`, an object with a string `code` and a string `message`.                                  |
| `event`   | The server                         | `name`: an event name. `data`: an object.                                                                                                                         |
| `bye`     | Both sides, as their last message  | `reason`: a string code. `message`: a string for people.                                                                                                          |

- `params`, `result`, `data` and `error` are always JSON objects, never a bare value or an array.
- Every character count in this file, for feature names as well as for `app.name` and `app.version`, is in Unicode code points, not in UTF-16 code units or bytes.
- Method, event and feature names are lowercase ASCII words joined by dots, such as `ping` or `directory.subscribe`. A received name is only checked to be a string: a name that is not in a table is unknown, not invalid.
- Replies come in any order. A client matches each reply to its request by `id`. A server may send events between replies.
- A side sends nothing before its preamble and hello, and nothing after a `bye`.

### Error codes

`error.code` is an open set. A reader that meets a code it does not know treats it as a failure with no further meaning, and shows its `message`.

| `code`           | When                                                                           |
| ---------------- | ------------------------------------------------------------------------------ |
| `unknown_method` | The method is not in the server's method table.                                |
| `invalid_params` | The params do not match the method's schema. The message names the first path. |
| `internal`       | The method failed in the server.                                               |

### `bye` reasons

`bye.reason` is an open set too. A reader treats an unknown reason as a closing, and shows its `message`.

| `reason`         | When                                                                 |
| ---------------- | -------------------------------------------------------------------- |
| `incompatible`   | The peer's protocol major version differs from this side's.          |
| `protocol_error` | The peer broke the rules of the stream or the envelope.              |
| `hello_timeout`  | The peer did not send a valid hello within 30 seconds of connecting. |
| `busy`           | The server already has its maximum number of connections.            |
| `stopping`       | The server is stopping.                                              |

## Validation and unknown things

Each side validates every message it receives before anything else reads it.

| A peer receives                                                                     | It does                                                 |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------- |
| A field it does not know                                                            | Ignores and drops the field.                            |
| A message with a `type` it does not know                                            | Ignores the message and keeps the connection.           |
| A frame of a kind it does not know                                                  | Skips the frame and keeps the connection.               |
| An event with a `name` it does not know                                             | Ignores the event.                                      |
| A request for a method it does not know                                             | Replies with `unknown_method` and keeps the connection. |
| A request whose params fail the method's schema                                     | Replies with `invalid_params` and keeps the connection. |
| A feature flag it does not know                                                     | Ignores it.                                             |
| A known `type` with a missing or wrong envelope field                               | Sends `bye` with `protocol_error` and closes.           |
| A message frame that is not UTF-8, not JSON, not an object, or has no string `type` | Sends `bye` with `protocol_error` and closes.           |
| A frame length out of bounds                                                        | Sends `bye` with `protocol_error` and closes.           |
| A stream that does not start with the preamble                                      | Closes, without a `bye`.                                |

The server also treats any message of a known type other than `hello` before the client's hello, and a second `hello`, as `protocol_error`. A message of an unknown type is ignored before the hello as well as after it, as the row above says. It ignores a `reply` or an `event` from a client, and a client ignores a `request` from the server, because a later version may define requests in that direction. A field such as `__proto__` or `constructor` is an ordinary unknown field.

## The hello and compatibility

- Each side sends its preamble and hello as soon as the connection is open, without waiting for the other's.
- The protocol major version is `protocolMajor` in `src/version.ts`, starting at 1. There is no minor version.
- Two peers can talk when their major versions are equal. Nothing else is compared. When they differ, the side that sees it sends `bye` with `incompatible` and closes. The peer has still received this side's hello, so it knows the other version and can offer an update.
- Each side announces the feature flags it supports. A feature is used on a connection only when both sides announced it: `featuresInUse` computes them from the two hellos. No flag is defined yet.

## Growth

- A change an older peer can ignore safely is made by growth alone: a new optional field, a new message type, a new method, a new event or a new error code or `bye` reason.
- A change an older peer must know about before it is used, such as a new frame kind, comes with a new feature flag.
- The major version goes up only for a change that cannot be made by growth. Within one major version nothing is removed, renamed or narrowed, including the limits above.
- The preamble, the frame header, `hello` and `bye` keep their shape across every major version, with fields only added. They are how two different majors still read each other's version.

## Adding a method

1. Add an entry to `methods` in `src/methods.ts`, with the zod schemas of its params and its result. Both are objects, and every new field in them is optional.
2. Add example params and results to `methodExamples` in `src/examples.ts`.
3. Add its handler to the server's handler table. The type of that table requires one handler per method.

An event is added the same way, to `events` in `src/methods.ts`, with examples. A reader that does not know it ignores it.

## The client side

`ClientConnection` in `src/client.ts` is the client side of a connection on any carrier. It is given a function that writes bytes and is fed the bytes that arrive. It sends its preamble and hello, checks the server's hello, sends requests with fresh ids, matches replies to them, checks each result against the method's schema, and reports events and how the connection ended. It holds no timers: a caller that wants a time limit sets one.
