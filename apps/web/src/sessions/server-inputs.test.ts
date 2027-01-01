import { composerReferencesFeature, maxDataBytes, skillTextFeature } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { connectedState, fakeServer, liveSource, result, sessionEntity } from "../test/server";
import { appFailures } from "./project-actions";
import { createServerSource } from "./server-source";

const attachment = {
  id: "a1",
  name: "logo.png",
  size: 3,
  kind: "image",
  mediaType: "image/png",
} as const;

function setUp() {
  const fake = fakeServer();
  return { fake, source: createServerSource(fake.server) };
}

describe("the composer through the desktop interface", () => {
  test("asks for the session's commands, including whether the agent has reported them", async () => {
    const { fake, source } = setUp();
    const listed = source.listCommands("s1");
    expect(fake.requests[0]).toMatchObject({
      method: "sessions.commands",
      params: { session: "s1" },
    });
    const value = {
      commands: [{ name: "echo", hint: "<text>", description: "Repeat the text" }],
      known: true,
    };
    fake.reply(result(value));
    expect(await listed).toEqual({ ok: true, value });
    const failed = source.listCommands("s1");
    fake.reply({ outcome: "error", code: "not_found", message: "Session gone" });
    expect(await failed).toEqual({
      ok: false,
      failure: { code: "not_found", message: "Session gone" },
    });
  });

  test("asks for the skills of an agent in a project, before a session has started", async () => {
    const { fake, source } = setUp();
    const listed = source.listSkills("codex", { project: "p1" });
    expect(fake.requests[0]).toMatchObject({
      method: "skills.list",
      params: { agent: "codex", target: { project: "p1" } },
    });
    const value = {
      skills: [{ name: "review", hint: null, description: null, skill: true as const }],
    };
    fake.reply(result(value));
    expect(await listed).toEqual({ ok: true, value });
  });

  test("asks only a server offering skill text for the exact name and target", async () => {
    const { fake, source } = await liveSource({
      state: connectedState(1, undefined, [skillTextFeature]),
    });
    const target = { session: "s" };
    const read = source.readSkill("pi", target, "skill:notes");
    expect(fake.requests).toContainEqual(
      expect.objectContaining({
        method: "skills.read",
        params: { agent: "pi", target, name: "skill:notes" },
      }),
    );
    fake.replyTo("skills.read", result({ text: "Write the notes." }));
    expect(await read).toEqual({ ok: true, value: { text: "Write the notes." } });
    const unavailable = source.readSkill("pi", { project: "p" }, "skill:notes");
    fake.replyTo("skills.read", {
      outcome: "error",
      code: "too_large",
      message: "These instructions are too long.",
    });
    expect(await unavailable).toEqual({
      ok: false,
      failure: { code: "too_large", message: "These instructions are too long." },
    });
    const old = await liveSource();
    expect(await old.source.readSkill("pi", target, "skill:notes")).toMatchObject({ ok: false });
    expect(old.fake.waiting()).not.toContain("skills.read");
  });

  test("finds paths, keeping their order and completeness", async () => {
    const target = { project: "p1" };
    const { fake, source } = setUp();
    const found = source.findFiles(target, "a");
    expect(fake.requests[0]).toMatchObject({
      method: "files.find",
      params: { target, query: "a" },
    });
    const value = { paths: ["src/a.ts", "data"], complete: false };
    fake.reply(result(value));
    expect(await found).toEqual({ ok: true, value });
    const failed = source.findFiles(target, "abc");
    fake.reply({ outcome: "error", code: "timed_out", message: "Listing took too long" });
    expect(await failed).toEqual({
      ok: false,
      failure: { code: "timed_out", message: "Listing took too long" },
    });
  });

  test.each([true, false])(
    "asks for folders and side chats only when negotiated (%s)",
    async (enabled) => {
      const { fake, source } = await liveSource({
        state: connectedState(1, undefined, enabled ? [composerReferencesFeature] : []),
      });
      const target = { project: "p1" };
      const found = source.findFiles(target, "tea", true);
      expect(fake.requests.at(-1)?.params).toEqual({
        target,
        query: "tea",
        ...(enabled && { folders: true }),
      });
      const paths = { paths: [], complete: true, ...(enabled && { folders: ["tea"] }) };
      fake.reply(result(paths));
      expect(await found).toEqual({ ok: true, value: paths });
      const chats = source.findChats("tea");
      if (enabled) {
        expect(fake.requests.at(-1)).toMatchObject({
          method: "sideChats.find",
          params: { query: "tea" },
        });
        fake.reply(result({ chats: [] }));
      } else expect(fake.requests.some((row) => row.method === "sideChats.find")).toBe(false);
      expect(await chats).toEqual({ ok: true, value: { chats: [] } });
    },
  );

  test("uploads the bytes with their name, size and signal, keeping the stored kind and name", async () => {
    const { fake, source } = setUp();
    const bytes = new Uint8Array([1, 2, 3]);
    const { signal } = new AbortController();
    fake.upload.mockResolvedValueOnce(result({ attachment }));
    expect(await source.upload("logo", bytes, signal)).toEqual({ ok: true, value: attachment });
    expect(fake.upload).toHaveBeenCalledExactlyOnceWith({ name: "logo", size: 3 }, bytes, signal);
    expect(fake.upload.mock.calls[0]![2]).toBe(signal);
    expect(fake.requests).toHaveLength(0);
  });

  test.each([
    ["too_many_uploads", "Too many uploads at once. Try again when one finishes."],
    ["storage_full", "The server has no room for this attachment."],
    ["invalid_params", "Server's message"],
  ])(
    "an upload refused with %s gives the code and the message for the user",
    async (code, message) => {
      const { fake, source } = setUp();
      fake.upload.mockResolvedValueOnce({ outcome: "error", code, message: "Server's message" });
      expect(await source.upload("a", new Uint8Array(), new AbortController().signal)).toEqual({
        ok: false,
        failure: { code, message },
      });
    },
  );

  test("a machine change drops an outstanding upload and a closed source makes no new upload", async () => {
    const { fake, source } = setUp();
    fake.setState(connectedState(1));
    fake.upload.mockResolvedValueOnce(result({ attachment }));
    const upload = () => source.upload("a", new Uint8Array(), new AbortController().signal);
    const waiting = upload();
    fake.setState(connectedState(2, "1", [], "other"));
    expect(await waiting).toEqual({ ok: false, failure: { message: appFailures.connection_lost } });
    source.close();
    expect(await upload()).toEqual({ ok: false, failure: { message: appFailures.not_connected } });
    expect(fake.upload).toHaveBeenCalledOnce();
  });

  test.each(["start", "steer", "queue"] as const)(
    "sends only attachment ids, in order, for %s",
    async (delivery) => {
      const { fake, source } = setUp();
      const sent = source.send("s1", "", delivery, ["b", "a"]);
      expect(fake.requests[0]).toMatchObject({
        method: "sessions.send",
        params: {
          session: "s1",
          text: "",
          attachments: ["b", "a"],
          ...(delivery === "start" ? {} : { delivery }),
        },
      });
      fake.reply(result({}));
      expect(await sent).toEqual({ ok: true, value: undefined });
    },
  );

  test("the first message carries the attachments and identifies the expired one on failure", async () => {
    const { fake, source } = setUp();
    const started = source.startSession({
      project: "p1",
      agent: "fake",
      text: "",
      mode: null,
      model: null,
      thinkingLevel: null,
      attachments: ["a", "b"],
    });
    expect(fake.requests[0]!.params).toEqual({ project: "p1", agent: "fake" });
    fake.reply(result({ session: sessionEntity("s2", 1) }));
    await vi.waitFor(() => expect(fake.waiting()).toEqual(["sessions.send"]));
    expect(fake.requests[0]!.params).toEqual({ session: "s2", text: "", attachments: ["a", "b"] });
    fake.reply({ outcome: "error", code: "not_found", message: 'No attachment has the id "b"' });
    expect(await started).toEqual({
      outcome: "not-sent",
      session: "s2",
      failure: {
        code: "not_found",
        message: "An attachment has expired. Attach it again.",
        attachment: "b",
      },
    });
  });

  test("a change of machine between creating a session and its first send drops the send", async () => {
    const { fake, source } = setUp();
    fake.setState(connectedState(1));
    const started = source.startSession({
      project: "p1",
      agent: "fake",
      text: "",
      mode: null,
      model: null,
      thinkingLevel: null,
      attachments: ["a"],
    });
    fake.replyTo("sessions.start", result({ session: sessionEntity("s2", 1) }));
    await Promise.resolve();
    fake.setState(connectedState(2, "1", [], "other"));
    await vi.waitFor(async () =>
      expect(await started).toEqual({
        outcome: "not-sent",
        session: "s2",
        failure: { message: appFailures.connection_lost },
      }),
    );
    expect(fake.waiting()).not.toContain("sessions.send");
  });

  test.each([
    ["not_found", "The upload has gone", "An attachment has expired. Attach it again."],
    ["session_busy", "Session is busy", "Session is busy"],
  ])(
    "a %s send failure without an id has the appropriate message",
    async (code, message, expected) => {
      const { fake, source } = setUp();
      const sent = source.send("s1", "", "queue", ["a"]);
      fake.reply({ outcome: "error", code, message });
      expect(await sent).toEqual({ ok: false, failure: { code, message: expected } });
    },
  );

  test("a missing session keeps the server's failure, even when sending attachments", async () => {
    const { fake, source } = setUp();
    const sent = source.send("s1", "text", "start", ["b"]);
    const failure = { code: "not_found", message: 'No session has the id "s1"' };
    fake.reply({ outcome: "error", ...failure });
    expect(await sent).toEqual({ ok: false, failure });
  });

  test("the queue and timeline keep attachment metadata", async () => {
    const { fake, source } = setUp();
    const queue = source.queue("s1");
    const entry = { id: "q", kind: "follow-up", text: "", at: 1, attachments: [attachment] };
    fake.reply(result({ entries: [entry] }));
    expect(await queue).toEqual({ ok: true, value: [entry] });
    const timeline = source.fetchTimeline("s1");
    const item = {
      id: "m",
      seq: 1,
      rev: 1,
      time: 1,
      kind: "user",
      text: "",
      attachments: [attachment],
    };
    fake.reply(result({ items: [item], older: false }));
    expect(await timeline).toEqual({ items: [item], hasOlder: false });
  });
});

describe("the video of a proof", () => {
  test("is read part by part, each from the data frame before its reply", async () => {
    const { fake, source } = setUp();
    const size = maxDataBytes + 2;
    const read = source.readVideo("s1", "i1", size, new AbortController().signal);
    const { transfer } = fake.requests[0]!.params as { transfer: number };
    const give = (bytes: Uint8Array<ArrayBuffer>, of = transfer) =>
      fake.frame({ machine: "local", connection: 1, kind: "data", transfer: of, bytes });
    expect(fake.requests[0]).toMatchObject({
      method: "proofs.video",
      params: { session: "s1", item: "i1", offset: 0, length: maxDataBytes },
    });
    give(new Uint8Array([9]), transfer + 1);
    give(new Uint8Array(maxDataBytes).fill(1));
    fake.reply(result({}));
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1));
    expect(fake.requests[0]!.params).toMatchObject({ offset: maxDataBytes, length: 2 });
    give(new Uint8Array([2, 3]));
    fake.reply(result({}));
    const outcome = await read;
    expect(outcome.ok && Array.from(outcome.value.slice(-3))).toEqual([1, 2, 3]);
  });

  test("fails with its reason, and when a part never came", async () => {
    const { fake, source } = setUp();
    const { signal } = new AbortController();
    const gone = source.readVideo("s1", "i1", 3, signal);
    fake.reply({ outcome: "error", code: "not_found", message: "Not kept." });
    expect(await gone).toEqual({ ok: false, failure: { code: "not_found", message: "Not kept." } });
    const lost = source.readVideo("s1", "i1", 3, signal);
    fake.reply(result({}));
    expect(await lost).toMatchObject({ ok: false, failure: { code: "connection_lost" } });
  });
});
