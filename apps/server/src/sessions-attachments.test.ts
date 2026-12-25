import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attachment } from "@whaleshark/protocol";
import { afterAll, describe, expect, test } from "vite-plus/test";
import { AttachmentStore } from "./attachments/store.ts";
import { setup, projectId, tick, refusalOf } from "./sessions-test-support.ts";

describe("attachments on messages", () => {
  const mebibyte = 1024 * 1024;
  const day = 24 * 60 * 60_000;
  const folders: string[] = [];
  afterAll(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });

  const attached = (options: Parameters<typeof setup>[0] = {}) => {
    const dataDir = mkdtempSync(join(tmpdir(), "ws-sess-"));
    folders.push(dataDir);
    const context = setup({ ...options, attachments: { dataDir } });
    const store = new AttachmentStore(context.db);
    let count = 0;
    const pending = (kind: "image" | "file" = "file", size = 10): Attachment => {
      const id = `00000000-0000-4000-8000-${String(++count).padStart(12, "0")}`;
      const attachment: Attachment = {
        id,
        kind,
        name: `${kind}-${count}`,
        size,
        mediaType: kind === "image" ? "image/png" : null,
      };
      store.insert({ ...attachment, file: attachment.name, since: context.clock.now() });
      mkdirSync(join(dataDir, "attachments", id), { recursive: true });
      writeFileSync(join(dataDir, "attachments", id, attachment.name), "x");
      return attachment;
    };
    const stateOf = (attachment: Attachment) => store.get(attachment.id)?.state;
    const path = (attachment: Attachment) =>
      join(dataDir, "attachments", attachment.id, attachment.name);
    const handed = (attachment: Attachment) => ({
      kind: attachment.kind,
      name: attachment.name,
      mediaType: attachment.mediaType,
      size: attachment.size,
      path: path(attachment),
    });
    return { ...context, store, pending, stateOf, path, handed };
  };

  test("a message with attachments and no text starts a turn: they become sent with its user item, and the agent gets each with its path", async () => {
    const context = attached();
    const image = context.pending("image");
    const file = context.pending();
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    context.sessions.send({ session: id, text: " ", attachments: [image.id, file.id] });
    await tick();
    expect(context.items(id)[0]).toMatchObject({
      kind: "user",
      text: " ",
      attachments: [image, file],
    });
    expect(context.last().turnAttachments).toEqual([[context.handed(image), context.handed(file)]]);
    expect([context.stateOf(image), context.stateOf(file)]).toEqual(["sent", "sent"]);
  });

  const refusals: [string, (context: ReturnType<typeof attached>) => string[], string, string][] = [
    [
      "an id no attachment has",
      () => ["00000000-0000-4000-8000-00000000ffff"],
      "not_found",
      'No attachment has the id "00000000-0000-4000-8000-00000000ffff"',
    ],
    [
      "an attachment already sent",
      (context) => {
        const sent = context.pending();
        context.store.send([sent.id], 0);
        return [sent.id];
      },
      "already_sent",
      'The attachment "00000000-0000-4000-8000-000000000001" is already on a message',
    ],
    [
      "the same attachment twice",
      (context) => {
        const one = context.pending();
        return [one.id, one.id];
      },
      "invalid_params",
      'The message names the attachment "00000000-0000-4000-8000-000000000001" twice',
    ],
    [
      "attachments of more than 50 MiB together",
      (context) => [
        context.pending("file", 20 * mebibyte).id,
        context.pending("file", 20 * mebibyte).id,
        context.pending("file", 10 * mebibyte + 1).id,
      ],
      "invalid_params",
      "The attachments of a message are at most 50 MiB together",
    ],
  ];

  test.each(refusals)("%s fails before anything changes", async (_, attachments, code, message) => {
    const context = attached();
    const ids = attachments(context);
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    expect(
      refusalOf(() => context.sessions.send({ session: id, text: "x", attachments: ids })),
    ).toEqual({ code, message });
    await tick();
    expect(context.items(id)).toEqual([]);
    expect(context.state(id)).toBe("idle");
    expect(context.opened).toEqual([]);
  });

  test("attachments of exactly 50 MiB together are sent", async () => {
    const context = attached();
    const ids = [20, 20, 10].map((size) => context.pending("file", size * mebibyte).id);
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    context.sessions.send({ session: id, text: "x", attachments: ids });
    await tick();
    expect(context.last().turnAttachments[0]).toHaveLength(3);
  });

  test.each([
    ["images", { images: false }, "image", 'The agent "test" does not take images'],
    ["files", { files: false }, "file", 'The agent "test" does not take files'],
  ] as const)(
    "a %s attachment for an agent that does not take them fails with unsupported, and the other kind is sent",
    async (_, capabilities, kind, message) => {
      const context = attached({ capabilities });
      const refusedOne = context.pending(kind);
      const other = context.pending(kind === "image" ? "file" : "image");
      const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
      expect(
        refusalOf(() =>
          context.sessions.send({ session: id, text: "x", attachments: [other.id, refusedOne.id] }),
        ),
      ).toEqual({ code: "unsupported", message });
      expect(context.stateOf(refusedOne)).toBe("pending");
      expect(context.stateOf(other)).toBe("pending");
      context.sessions.send({ session: id, text: "x", attachments: [other.id] });
      expect(context.stateOf(other)).toBe("sent");
    },
  );

  test("a queued message keeps its attachments queued, lists them, and sends them when it drains", async () => {
    const context = attached();
    const first = context.pending();
    const second = context.pending("image");
    const id = await context.running();
    context.sessions.send({
      session: id,
      text: "then this",
      delivery: "queue",
      attachments: [first.id, second.id],
    });
    expect([context.stateOf(first), context.stateOf(second)]).toEqual(["queued", "queued"]);
    expect(context.sessions.queue({ session: id }).entries).toEqual([
      expect.objectContaining({ text: "then this", attachments: [first, second] }),
    ]);
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(context.last().turnAttachments.at(-1)).toEqual([
      context.handed(first),
      context.handed(second),
    ]);
    expect([context.stateOf(first), context.stateOf(second)]).toEqual(["sent", "sent"]);
    expect(
      context
        .items(id)
        .filter((item) => item.kind === "user")
        .at(-1),
    ).toMatchObject({
      text: "then this",
      attachments: [first, second],
    });
  });

  test("a queued message removed from the queue makes its attachments pending again, with a new hour, so they can be sent again", async () => {
    const context = attached();
    const first = context.pending();
    const second = context.pending();
    const id = await context.running();
    context.sessions.send({
      session: id,
      text: "later",
      delivery: "queue",
      attachments: [first.id, second.id],
    });
    context.clock.advance(50 * 60_000);
    const [entry] = context.sessions.queue({ session: id }).entries;
    context.sessions.unqueue({ session: id, entry: entry!.id });
    expect(context.store.get(first.id)).toMatchObject({
      state: "pending",
      since: context.clock.now(),
    });
    expect(context.stateOf(second)).toBe("pending");
    context.sessions.send({
      session: id,
      text: "again",
      delivery: "queue",
      attachments: [second.id, first.id],
    });
    expect(context.sessions.queue({ session: id }).entries[0]?.attachments).toEqual([
      second,
      first,
    ]);
  });

  test("a steered message hands its attachments to the agent, and they become sent when it is taken", async () => {
    const context = attached();
    const file = context.pending();
    const id = await context.running();
    context.sessions.send({ session: id, text: "look", delivery: "steer", attachments: [file.id] });
    const [steer] = context.last().steers;
    expect(context.last().steerAttachments.get(steer!.key)).toEqual([context.handed(file)]);
    expect(context.stateOf(file)).toBe("queued");
    context.report({ type: "message-taken", key: steer!.key });
    expect(context.stateOf(file)).toBe("sent");
    expect(context.items(id).at(-1)).toMatchObject({
      kind: "user",
      text: "look",
      attachments: [file],
    });
  });

  test("a steered message the agent did not take turns back into a follow-up, and its attachments stay queued", async () => {
    const context = attached();
    const file = context.pending();
    const id = await context.running();
    context.sessions.send({ session: id, text: "look", delivery: "steer", attachments: [file.id] });
    context.report({ type: "turn-ended", outcome: "interrupted" });
    await tick();
    expect(context.sessions.queue({ session: id }).entries).toEqual([
      expect.objectContaining({ kind: "follow-up", attachments: [file] }),
    ]);
    expect(context.stateOf(file)).toBe("queued");
  });

  test("an attachment of a running turn is kept by pruning past its 30 days until the turn ends", async () => {
    const context = attached();
    const file = context.pending();
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    context.sessions.send({ session: id, text: "x", attachments: [file.id] });
    await tick();
    context.clock.advance(31 * day);
    context.attachments.prune();
    expect(context.stateOf(file)).toBe("sent");
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
    context.attachments.prune();
    expect(context.stateOf(file)).toBeUndefined();
  });

  test("thirty-one days after a send the file is gone, and the user item still lists the attachment", async () => {
    const context = attached();
    const file = context.pending();
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    context.sessions.send({ session: id, text: "x", attachments: [file.id] });
    await tick();
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
    context.clock.advance(30 * day);
    context.attachments.prune();
    expect(existsSync(context.path(file))).toBe(true);
    context.clock.advance(day);
    context.attachments.prune();
    expect(context.stateOf(file)).toBeUndefined();
    expect(existsSync(context.path(file))).toBe(false);
    expect(context.items(id)[0]).toMatchObject({ kind: "user", attachments: [file] });
  });

  test("a queued attachment of an archived session is kept by pruning while its entry waits", async () => {
    const context = attached();
    const file = context.pending();
    const id = await context.running();
    context.sessions.send({
      session: id,
      text: "later",
      delivery: "queue",
      attachments: [file.id],
    });
    context.report({ type: "turn-ended", outcome: "interrupted" });
    await tick();
    await context.sessions.archive({ session: id, archived: true });
    context.clock.advance(31 * day);
    context.attachments.prune();
    expect(context.stateOf(file)).toBe("queued");
    expect(existsSync(context.path(file))).toBe(true);
    const [entry] = context.sessions.queue({ session: id }).entries;
    context.sessions.unqueue({ session: id, entry: entry?.id as string });
    expect(context.stateOf(file)).toBe("pending");
  });
});
