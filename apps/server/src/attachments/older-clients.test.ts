import { describe, expect, test } from "vite-plus/test";
import { encodeMessage, maxNoticeLength, preamble, type Attachment } from "@whaleshark/protocol";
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
      "timeline.subscribe",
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

describe("lines about threads for a client that does not know them", () => {
  const thread = (title: string) => ({ id: "Qa2Ws3Ed4Rf5Tg6Yh7Uj8K", session: null, title });
  const line = (act: string, ...titles: string[]) => ({
    id: "l1",
    seq: 4,
    rev: 5,
    time: 6,
    kind: "threads",
    act,
    threads: titles.map(thread),
  });
  const known = [audioFeature, "mcp-apps", "proofs"];
  const text = (item: object) => (forFeatures(item, known) as { text: string }).text;

  test.each([
    ["started", ["Basket"], "Started a thread: Basket"],
    ["started", ["Basket", "Till"], "Started 2 threads: Basket, Till"],
    ["sent", ["Basket"], "Wrote to a thread: Basket"],
    ["sent", ["Basket", "Till"], "Wrote to 2 threads: Basket, Till"],
    ["suggested", ["Basket"], "Suggested a thread: Basket"],
    ["suggested", ["A", "B", "C"], "Suggested 3 threads: A, B, C"],
    ["moved", ["Basket"], "Moved a session into the project: Basket"],
    ["moved", ["Basket", "Till"], "Moved 2 sessions into the project: Basket, Till"],
    ["left", ["Basket"], "Took a thread out: Basket"],
    ["left", ["Basket", "Till"], "Took 2 threads out: Basket, Till"],
    ["put-aside", ["Basket"], "Thread: Basket"],
    ["constructor", ["Basket", "Till"], "Threads: Basket, Till"],
  ])("%s with %j is a notice with the same words", (act, titles, words) => {
    const item = line(act, ...titles);
    const notice = { id: "l1", seq: 4, rev: 5, time: 6, kind: "notice", text: words };
    for (const wrap of [
      (value: object) => ({ items: [value], older: false }),
      (value: object) => ({ epoch: "e", seq: 5, reset: true, items: [value], older: false }),
      (value: object) => ({ session: "s", epoch: "e", previous: 4, seq: 5, items: [value] }),
    ])
      expect(forFeatures(wrap(item), known)).toEqual(wrap(notice));
    expect(forFeatures(item, [...known, "mission-thread-items"])).toBe(item);
  });

  test("news keeps its threads", () => {
    const item = { kind: "user", text: "", news: { reported: 1, threads: [thread("Basket")] } };
    expect(forFeatures(item, known)).toBe(item);
  });

  test("a title is not read as Markdown", () => {
    for (const [title, shown] of [
      ["*a* __b__ `c` ~~d~~", "\\*a\\* \\_\\_b\\_\\_ \\`c\\` \\~\\~d\\~\\~"],
      ["snake_case in src/till.ts (again)", "snake_case in src/till.ts (again)"],
      ["[a](b) ![c](d.png)", "[a] (b) ![c] (d.png)"],
      [
        "https://a.example www.a.example a@a.example",
        "https\\://a.example www\\.a.example a\\@a.example",
      ],
      ["<b>1 < 2</b> &amp; & $x$", "\\<b>1 < 2\\</b> \\&amp; & \\$x\\$"],
      ["C:\\new \\* \\", "C:\\new \\\\\\* \\\\"],
      ["one\n\n# two", "one # two"],
    ] as const)
      expect(text(line("started", title))).toBe(`Started a thread: ${shown}`);
  });

  test("20 titles of the greatest length fit in a notice", () => {
    for (const letter of ["a", "*", "𝄞"]) {
      const words = text(line("started", ...Array.from({ length: 20 }, () => letter.repeat(200))));
      const { length } = Array.from(words);
      expect(length).toBeLessThanOrEqual(maxNoticeLength);
      expect(length).toBeGreaterThan(maxNoticeLength - 50);
      expect(words.split(", ")).toHaveLength(20);
      expect(new Set(words.split(", ").slice(1)).size).toBe(1);
      expect(words.endsWith("…")).toBe(true);
    }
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

test("the short queue and timeline views leave all ordered attachments recoverable", () => {
  const attachments = Array.from({ length: 30 }, (_, i) => ({ ...image, id: String(i) }));
  const entry = { text: "", attachments, reused: ["1", "12"] };
  const data = { entries: [entry], items: [{ ...entry, kind: "user" }] };
  const old = forFeatures(data, []);
  for (const row of [...old.entries, ...old.items]) {
    expect(row.attachments).toEqual(attachments.slice(0, 10));
    expect(row.text).toContain("20 more attachments");
    expect(row.reused).toEqual(["1"]);
  }
  expect(forFeatures(data, ["large-attachments"])).toBe(data);
  expect(data.entries[0]?.attachments).toHaveLength(30);
  expect(entry.text).toBe("");
});
