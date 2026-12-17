import { describe, expect, test } from "vite-plus/test";
import { encodeMessage, preamble, type Attachment } from "@whaleshark/protocol";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { clientHello } from "../test-support.ts";
import { audioFeature, carriesAttachments, withoutRecordings } from "./older-clients.ts";

const recording = {
  id: "r1",
  kind: "audio",
  name: "Recording.wav",
  size: 44,
  mediaType: "audio/wav",
  durationMs: 1000,
};
const image = { id: "i1", kind: "image", name: "a.png", size: 1, mediaType: "image/png" };

describe("recordings for a client without the feature", () => {
  test("a recording anywhere in a reply is shown as a file, and nothing else changes", () => {
    const items = [
      { kind: "user", text: "", attachments: [image, recording] },
      { kind: "assistant", text: "audio" },
    ];
    const shown = withoutRecordings({ items, next: null });
    expect(shown.items[0]).toEqual({
      kind: "user",
      text: "",
      attachments: [
        image,
        { id: "r1", kind: "file", name: "Recording.wav", size: 44, mediaType: null },
      ],
    });
    expect(shown.items[0]?.attachments?.[0]).toBe(image);
    expect(shown.items[1]).toBe(items[1]);
    expect(recording.kind).toBe("audio");
  });

  test("a value without a recording is returned as it is", () => {
    const value = { entries: [{ attachments: [image] }], count: 1 };
    expect(withoutRecordings(value)).toBe(value);
    expect(withoutRecordings(null)).toBeNull();
    expect(withoutRecordings({ kind: "audio" })).toEqual({ kind: "audio" });
  });

  test("only replies and events that hold messages are walked", () => {
    for (const name of [
      "timeline.fetch",
      "timeline.changed",
      "sessions.queue",
      "attachments.upload",
    ])
      expect(carriesAttachments(name)).toBe(true);
    for (const name of ["directory.changed", "files.read", "dictation.changed"])
      expect(carriesAttachments(name)).toBe(false);
  });
});

describe("a connection", () => {
  test.each([
    [[audioFeature], recording],
    [[], { id: "r1", kind: "file", name: "Recording.wav", size: 44, mediaType: null }],
  ])("whose client announces %j is sent a stored recording as %j", (features, shown) => {
    const handlers = {
      ...setupHandlers(),
      "attachments.upload": () => ({ attachment: recording as Attachment }),
    };
    const { connection, sent, request } = setupConnection({ handlers });
    connection.receive(Buffer.concat([preamble, encodeMessage({ ...clientHello(), features })]));
    request(1, "attachments.upload", { name: "Recording.wav", size: 44, transfer: 1 });
    expect(sent.at(-1)).toMatchObject({ type: "reply", id: 1, result: { attachment: shown } });
  });
});
