import { describe, expect, test } from "vite-plus/test";
import { encodeMessage, preamble, type Attachment } from "@whaleshark/protocol";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { clientHello } from "../test-support.ts";
import { audioFeature, carriesNewerKinds, forFeatures } from "./older-clients.ts";

const recording = {
  id: "r1",
  kind: "audio",
  name: "Recording.wav",
  size: 44,
  mediaType: "audio/wav",
  durationMs: 1000,
};
const image = { id: "i1", kind: "image", name: "a.png", size: 1, mediaType: "image/png" };

test("only a client that shows MCP apps gets the view id", () => {
  const tool = { kind: "other", name: "notes.show" };
  const item = { kind: "tool", tool: { ...tool, app: "a" } };
  expect(forFeatures(item, [])).toEqual({ kind: "tool", tool });
  expect(forFeatures(item, ["mcp-apps"])).toBe(item);
});

describe("recordings for a client without the feature", () => {
  test("a recording anywhere in a reply is shown as a file, and nothing else changes", () => {
    const items = [
      { kind: "user", text: "", attachments: [image, recording] },
      { kind: "assistant", text: "audio" },
    ];
    const shown = forFeatures({ items, next: null }, []);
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
    expect(forFeatures(value, [])).toBe(value);
    expect(forFeatures(null, [])).toBeNull();
    expect(forFeatures({ kind: "audio" }, [])).toEqual({ kind: "audio" });
  });

  test("only replies and events that hold messages are walked", () => {
    for (const name of [
      "timeline.fetch",
      "timeline.changed",
      "sessions.queue",
      "attachments.upload",
    ])
      expect(carriesNewerKinds(name)).toBe(true);
    for (const name of ["directory.changed", "files.read", "dictation.changed"])
      expect(carriesNewerKinds(name)).toBe(false);
  });
});

test("a proof is a notice for a client that does not know it, and itself for another", () => {
  const proof = {
    id: "p1",
    seq: 4,
    rev: 5,
    time: 6,
    kind: "proof",
    proof: "p1",
    title: "Pairing a phone",
    advice: "Take it.",
    shows: { kind: "picture" },
    state: "ready",
  };
  const page = { items: [proof, { kind: "user", text: "proof" }] };
  expect(forFeatures(page, [audioFeature, "proofs"])).toBe(page);
  expect(forFeatures(page, [audioFeature]).items).toEqual([
    {
      id: "p1",
      seq: 4,
      rev: 5,
      time: 6,
      kind: "notice",
      text: "Pairing a phone: Take it.\n\nUpdate this app to look at it.",
    },
    page.items[1],
  ]);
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
