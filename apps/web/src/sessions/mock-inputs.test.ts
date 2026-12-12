import {
  maxAttachmentNameLength,
  maxConnectionUploads,
  maxFileBytes,
  maxFindQueryLength,
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxMessageAttachments,
  maxStoredAttachmentBytes,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { project, session, T0 } from "../test/sessions";
import { createMockSource, maxSessions } from "./mock";
import type { Outcome } from "./project-actions";
import { sampleSet } from "./sample";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

function value<T>(result: Outcome<T>): T {
  if (!result.ok) throw new Error(result.failure.message);
  return result.value;
}

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const file = new Uint8Array([1, 2, 3]);

function setUp() {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [session("a"), session("b", { agent: "sample-careful" })],
    },
    {
      agent: { reply: () => [{ delay: 0, state: "done" }], followUp: () => [] },
    },
  );
  const { signal } = new AbortController();
  const upload = async (bytes: Uint8Array = file, name = "report.txt") =>
    value(await source.upload(name, bytes, signal));
  const queue = async () => value(await source.queue("a"));
  const users = async (id = "a") =>
    (await source.fetchTimeline(id)).items.filter((item) => item.kind === "user");
  return { source, signal, upload, queue, users };
}

describe("sample data for the composer", () => {
  test("only an agent offering commands lists them, and only once started", async () => {
    const { source } = setUp();
    expect(await source.listCommands("missing")).toMatchObject({ failure: { code: "not_found" } });
    expect(await source.listCommands("b")).toMatchObject({ failure: { code: "unsupported" } });
    expect(value(await source.listCommands("a"))).toEqual({ known: false, commands: [] });
    value(await source.send("a", "Hello", "start"));
    expect(value(await source.listCommands("a"))).toMatchObject({
      known: true,
      commands: expect.arrayContaining([
        { name: "edit", description: expect.any(String), hint: "<task>" },
        { name: "long", description: expect.any(String), hint: null },
      ]),
    });
  });

  test("matches paths in order, with the file name first, for sessions and projects", async () => {
    const { source } = setUp();
    for (const target of [{ session: "b" }, { project: "p1" }]) {
      expect(value(await source.findFiles(target, "Nt"))).toEqual({
        paths: ["notes.txt", "src/notes.test.ts", "My Notes/plan.md"],
        complete: true,
      });
      expect(value(await source.findFiles(target, "a")).paths).toEqual([
        "src/App.tsx",
        "README.md",
        "My Notes/plan.md",
      ]);
      expect(value(await source.findFiles(target, "no-match")).paths).toEqual([]);
      expect(value(await source.findFiles(target, "")).paths.length).toBeGreaterThan(3);
    }
    for (const target of [{ session: "none" }, { project: "none" }]) {
      expect(await source.findFiles(target, "")).toMatchObject({ failure: { code: "not_found" } });
    }
    expect(
      await source.findFiles({ session: "a" }, "x".repeat(maxFindQueryLength + 1)),
    ).toMatchObject({ failure: { code: "invalid_params" } });
  });

  test("sample timelines contain both images and files", () => {
    const sample = sampleSet(T0);
    const kinds = Object.values(sample.timelines ?? {})
      .flat()
      .flatMap((item) =>
        item.kind === "user" ? (item.attachments?.map((a) => a.kind) ?? []) : [],
      );
    expect(kinds).toEqual(expect.arrayContaining(["image", "file"]));
  });
});

describe("sample uploads", () => {
  test.each([
    [png, "image/png"],
    [new Uint8Array([255, 216, 255]), "image/jpeg"],
    [new TextEncoder().encode("GIF87a"), "image/gif"],
    [new TextEncoder().encode("GIF89a"), "image/gif"],
    [new TextEncoder().encode("RIFF1234WEBP"), "image/webp"],
    [new TextEncoder().encode("RIFF1234ABCD"), null],
    [new TextEncoder().encode("abcd1234WEBP"), null],
    [png.subarray(0, 7), null],
    [new Uint8Array(), null],
  ] as const)("takes its kind from the bytes %o and cleans the name", async (bytes, mediaType) => {
    const { upload } = setUp();
    expect(await upload(bytes, "a/b\n\x00c.png")).toEqual({
      id: expect.any(String),
      name: "a_b__c.png",
      kind: mediaType ? "image" : "file",
      mediaType,
      size: bytes.length,
    });
  });

  test("accepts each size limit and refuses larger uploads or longer names", async () => {
    const { source, signal, upload } = setUp();
    const bytes = new Uint8Array(maxFileBytes + 1);
    const name = "a".repeat(maxAttachmentNameLength);
    expect(await upload(bytes.subarray(0, maxFileBytes), name)).toMatchObject({
      size: maxFileBytes,
      kind: "file",
    });
    expect(await source.upload(name + "b", file, signal)).toMatchObject({
      failure: { code: "invalid_params" },
    });
    expect(await source.upload(name, bytes, signal)).toMatchObject({
      failure: { code: "invalid_params" },
    });
    bytes.set(png);
    expect(await upload(bytes.subarray(0, maxImageBytes))).toMatchObject({
      size: maxImageBytes,
      kind: "image",
    });
    expect(await source.upload(name, bytes.subarray(0, maxImageBytes + 1), signal)).toMatchObject({
      failure: { code: "invalid_params", message: "An image is at most 5 MiB" },
    });
  });

  test("a dropped upload releases its slot, and the fifth simultaneous upload cannot start", async () => {
    const { source, upload, signal } = setUp();
    const controller = new AbortController();
    const first = source.upload("a", file, controller.signal);
    const others = Array.from({ length: maxConnectionUploads - 1 }, () => upload());
    const last = source.upload("z", file, signal);
    controller.abort();
    expect(await first).toMatchObject({ ok: false });
    expect(await last).toMatchObject({
      failure: {
        code: "too_many_uploads",
        message: "Too many uploads at once. Try again when one finishes.",
      },
    });
    await Promise.all(others);
    expect(await upload()).toMatchObject({ size: file.length });
  });

  test("pending and queued uploads count towards storage until sent, then make room", async () => {
    const { source, signal, upload } = setUp();
    const bytes = new Uint8Array(maxFileBytes);
    const first = await upload(bytes);
    for (let left = maxStoredAttachmentBytes - maxFileBytes; left > 0; left -= maxFileBytes)
      await upload(bytes.subarray(0, left));
    value(await source.send("a", "Go", "start"));
    value(await source.send("a", "Later", "queue", [first.id]));
    expect(await source.upload("extra", file, signal)).toMatchObject({
      failure: { code: "storage_full", message: "The machine has no room for this attachment." },
    });
    await vi.runAllTimersAsync();
    expect(await upload(bytes)).toMatchObject({ size: maxFileBytes });
  });

  test("empty uploads cannot grow the pending list indefinitely, and expired entries make room", async () => {
    const { source, signal, upload } = setUp();
    const empty = new Uint8Array();
    for (let i = 0; i < maxSessions * maxMessageAttachments; i++) await upload(empty);
    expect(await source.upload("extra", empty, signal)).toMatchObject({
      failure: { code: "storage_full" },
    });
    vi.setSystemTime(T0 + 60 * 60_000 + 1);
    expect(await upload(empty)).toMatchObject({ size: 0 });
  });
});

describe("sample messages with attachments", () => {
  test("enforces the count, distinct ids and total bytes without consuming any on failure", async () => {
    const { source, upload, users } = setUp();
    const bytes = new Uint8Array(maxFileBytes);
    const ids: string[] = [];
    for (let left = maxMessageAttachmentBytes; left > 0; left -= maxFileBytes)
      ids.push((await upload(bytes.subarray(0, left))).id);
    const extra = (await upload(new Uint8Array(1))).id;
    expect(await source.send("a", "", "start", [...ids, extra])).toMatchObject({
      failure: {
        code: "invalid_params",
        message: "The attachments of a message are at most 50 MiB together",
      },
    });
    expect(await source.send("a", "", "start", [extra, extra])).toMatchObject({
      failure: { code: "invalid_params" },
    });
    while (ids.length < maxMessageAttachments) ids.push((await upload(new Uint8Array())).id);
    expect(await source.send("a", "", "start", [...ids, "missing"])).toMatchObject({
      failure: { code: "invalid_params" },
    });
    expect(await source.send("a", "", "start", [])).toMatchObject({
      failure: { code: "invalid_params" },
    });
    expect(await users()).toEqual([]);
    value(await source.send("a", "", "start", ids));
    expect((await users())[0]?.attachments?.map((a) => a.id)).toEqual(ids);
  });

  test("the first send takes attachments and reports the expired id if it fails", async () => {
    const { source, upload, users } = setUp();
    const ready = await upload(png);
    const request = {
      project: "p1",
      agent: "sample-ready",
      text: "",
      attachments: [ready.id],
      mode: null,
      model: null,
      thinkingLevel: null,
    };
    const started = await source.startSession(request);
    if (started.outcome !== "started") throw new Error(started.failure.message);
    expect(await users(started.session)).toMatchObject([{ text: "", attachments: [ready] }]);
    const expired = await upload();
    vi.setSystemTime(T0 + 60 * 60_000 + 1);
    expect(await source.startSession({ ...request, attachments: [expired.id] })).toMatchObject({
      outcome: "not-sent",
      failure: {
        code: "not_found",
        attachment: expired.id,
        message: "An attachment has expired. Attach it again.",
      },
    });
  });

  test("a new upload cannot replace a file in a queue supplied with the sample set", async () => {
    const attached = {
      id: "upload-1",
      size: 42,
      kind: "file",
      name: "sample",
      mediaType: null,
    } as const;
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("a", { state: "stopped", queue: { count: 1, version: 1 } })],
      queues: { a: [{ id: "q1", kind: "follow-up", text: "", at: T0, attachments: [attached] }] },
    });
    const next = value(await source.upload("new", png, new AbortController().signal));
    expect(next.id).not.toBe(attached.id);
    expect(await source.send("a", "", "start", [attached.id])).toMatchObject({
      failure: { code: "already_sent" },
    });
    value(await source.unqueue("a", "q1"));
    value(await source.send("a", "", "start", [attached.id, next.id]));
    expect((await source.fetchTimeline("a")).items).toMatchObject([
      { kind: "user", attachments: [attached, next] },
    ]);
  });

  test("only pending uploads of kinds the agent accepts can go on another message", async () => {
    const { source, upload, users, queue } = setUp();
    const image = await upload(png);
    const report = await upload();
    for (const { id } of [image, report])
      expect(await source.send("b", "", "start", [id])).toMatchObject({
        failure: { code: "unsupported" },
      });
    value(await source.send("a", "Start", "start"));
    value(await source.send("a", "Then", "queue", [report.id, image.id]));
    const [entry] = await queue();
    expect(entry?.attachments).toEqual([report, image]);
    expect(await source.send("a", "", "queue", [report.id])).toMatchObject({
      failure: { code: "already_sent" },
    });
    expect(await source.send("a", "", "queue", [report.id, "missing"])).toMatchObject({
      failure: { code: "not_found", attachment: "missing" },
    });
    vi.setSystemTime(T0 + 60 * 60_000 + 1);
    value(await source.unqueue("a", entry!.id));
    value(await source.send("a", "Now", "steer", [image.id]));
    value(await source.send("a", "", "queue", [report.id]));
    expect(await queue()).toMatchObject([
      { kind: "steer", attachments: [image] },
      { kind: "follow-up", attachments: [report] },
    ]);
    await vi.runAllTimersAsync();
    expect(await users()).toMatchObject([
      { text: "Start" },
      { text: "Now", attachments: [image] },
      { text: "", attachments: [report] },
    ]);
    expect(await source.send("a", "", "start", [report.id])).toMatchObject({
      failure: { code: "already_sent" },
    });
  });
});
