import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attachment } from "@whaleshark/protocol";
import { afterAll, describe, expect, test, vi } from "vite-plus/test";
import { AttachmentStore } from "./attachments/store.ts";
import { idleCloseMs } from "./sessions.ts";
import { setup, projectId, tick, refusalOf } from "./sessions-test-support.ts";

let unreadable: string | undefined;
let inaccessible: string | undefined;

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    accessSync(path: string, mode?: number) {
      if (path === unreadable && mode === fs.constants.R_OK)
        throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      fs.accessSync(path, mode);
    },
    lstatSync(path: string, options?: Parameters<typeof fs.lstatSync>[1]) {
      if (path === inaccessible)
        throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      return fs.lstatSync(path, options);
    },
  };
});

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
      const file = join(dataDir, "attachments", id, attachment.name);
      writeFileSync(file, "");
      truncateSync(file, size);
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
    return { ...context, dataDir, store, pending, stateOf, path, handed };
  };

  test.each([
    { files: false, sizes: [1], code: "unsupported" },
    { files: true, sizes: [20, 20, 11], code: "invalid_params" },
  ])("a refused answer leaves all uploads pending ($code)", async ({ files, sizes, code }) => {
    const context = attached({ capabilities: { files } });
    const session = await context.running();
    const uploads = sizes.map((size) => context.pending("file", size * mebibyte));
    context.report({
      type: "request",
      key: "ask",
      details: {
        kind: "question",
        questions: [{ text: "Which?", header: null, written: true, multiple: false, options: [] }],
      },
    });
    const item = context.items(session).find((item) => item.kind === "request");
    if (item?.kind !== "request" || !("request" in item)) throw new Error("Missing question");
    expect(
      refusalOf(() =>
        context.sessions.answer({
          session,
          request: item.request,
          answer: {
            kind: "question",
            answers: [{ chosen: [], written: null, attachments: uploads.map((file) => file.id) }],
          },
        }),
      ).code,
    ).toBe(code);
    expect(uploads.map(context.stateOf)).toEqual(sizes.map(() => "pending"));
    expect(context.last().answers).toEqual([]);
  });

  test("each written answer keeps its own files, including after a refused send", async () => {
    const context = attached();
    const session = await context.running();
    const question = { text: "Which?", header: null, written: true, multiple: false, options: [] };
    context.report({
      type: "request",
      key: "ask",
      details: { kind: "question", questions: [question, question] },
    });
    const request = context.items(session).find((item) => item.kind === "request");
    if (request?.kind !== "request" || !("request" in request)) throw new Error("Missing question");
    const picture = context.pending("image");
    const file = context.pending();
    const send = (id: string) =>
      context.sessions.answer({
        session,
        request: request.request,
        answer: {
          kind: "question",
          answers: [
            { chosen: [], written: null, attachments: [picture.id] },
            { chosen: [], written: "Here", attachments: [id] },
          ],
        },
      });
    expect(refusalOf(() => send(picture.id)).code).toBe("invalid_params");
    expect(refusalOf(() => send("missing")).code).toBe("not_found");
    expect(context.stateOf(picture)).toBe("pending");
    send(file.id);
    await tick();
    expect(context.items(session)).toContainEqual(
      expect.objectContaining({
        kind: "request",
        answers: [
          { chosen: [], written: null, attachments: [picture] },
          { chosen: [], written: "Here", attachments: [file] },
        ],
      }),
    );
    expect(context.last().answers).toEqual([
      {
        key: "ask",
        answer: {
          kind: "question",
          answers: [
            {
              chosen: [],
              attachments: [picture.id],
              written: "Attached file: " + context.path(picture),
            },
            {
              chosen: [],
              attachments: [file.id],
              written: "Here\nAttached file: " + context.path(file),
            },
          ],
        },
      },
    ]);
    context.clock.advance(31 * day);
    context.attachments.prune();
    expect(context.stateOf(file)).toBe("sent");
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
    context.attachments.prune();
    expect(context.stateOf(file)).toBeUndefined();
  });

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
      "attachments of more than 100 MiB together",
      (context) => [
        context.pending("file", 45 * mebibyte).id,
        context.pending("file", 45 * mebibyte).id,
        context.pending("file", 10 * mebibyte + 1).id,
      ],
      "invalid_params",
      "The attachments of a message are at most 100 MiB together",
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

  test("attachments of exactly 100 MiB together are sent", async () => {
    const context = attached();
    const ids = [45, 45, 10].map((size) => context.pending("file", size * mebibyte).id);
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
    inaccessible = context.path(first);
    try {
      context.attachments.prune();
    } finally {
      inaccessible = undefined;
    }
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

  test("pruning keeps a pending attachment it cannot inspect", () => {
    const context = attached();
    const file = context.pending();
    inaccessible = context.path(file);
    try {
      context.attachments.prune();
    } finally {
      inaccessible = undefined;
    }
    expect(context.stateOf(file)).toBe("pending");
    expect(existsSync(context.path(file))).toBe(true);
  });

  test.each(["queue", "edit", "restore"])(
    "can %s a waiting message while its file is unreadable",
    async (operation) => {
      const context = attached();
      const file = context.pending();
      const session = await context.running();
      const message = { session, text: "later", attachments: [file.id] };
      const queue = () => context.sessions.send({ ...message, delivery: "queue" });
      const entries = () => context.sessions.queue({ session }).entries;
      if (operation !== "queue") queue();
      unreadable = context.path(file);
      try {
        if (operation === "queue") queue();
        else {
          const entry = entries()[0]!.id;
          if (operation === "edit")
            context.sessions.editQueued({ ...message, entry, text: "edited" });
          else {
            context.sessions.unqueue({ session, entry });
            context.sessions.restoreQueued({ session, entry });
          }
        }
        context.report({ type: "turn-ended", outcome: "done" });
        await tick();
        expect(context.last().turns).toEqual(["go"]);
        expect(entries()).toEqual([
          expect.objectContaining({
            text: operation === "edit" ? "edited" : "later",
            attachments: [file],
          }),
        ]);
        expect(context.stateOf(file)).toBe("queued");
      } finally {
        unreadable = undefined;
      }
      const [queued] = entries();
      context.sessions.sendQueued({ session, entry: queued!.id, revision: queued!.revision });
      await tick();
      expect(context.last().turnAttachments.at(-1)).toEqual([context.handed(file)]);
    },
  );

  test.each(["inspect", "read"])(
    "a queued message waits if the server cannot %s its file",
    async (operation) => {
      const context = attached();
      const file = context.pending();
      const id = await context.running();
      context.sessions.send({
        session: id,
        text: "later",
        delivery: "queue",
        attachments: [file.id],
      });
      if (operation === "inspect") inaccessible = context.path(file);
      else unreadable = context.path(file);
      try {
        context.report({ type: "turn-ended", outcome: "done" });
        await tick();
        expect(context.stateOf(file)).toBe("queued");
        expect(context.last().turnAttachments).toHaveLength(1);
      } finally {
        inaccessible = undefined;
        unreadable = undefined;
      }
    },
  );

  test("a file lost while the agent opens fails the turn before handoff", async () => {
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
    context.clock.advance(idleCloseMs);
    await tick();
    let release = () => {};
    context.failures.hold = new Promise<void>((resolve) => (release = resolve));
    const [entry] = context.sessions.queue({ session: id }).entries;
    context.sessions.sendQueued({ session: id, entry: entry!.id });
    await tick();
    expect(context.opened).toHaveLength(1);
    rmSync(context.path(file));
    release();
    await tick();
    expect(context.opened).toHaveLength(2);
    expect(context.last().turns).toEqual([]);
    expect(context.state(id)).toBe("error");
    expect(context.items(id)).toContainEqual(
      expect.objectContaining({ kind: "user", text: "later", attachments: [file] }),
    );
  });

  test.each(["missing", "short"])(
    "a message waits in the queue if its attachment is %s",
    async (when) => {
      const context = attached();
      const file = context.pending();
      const id = await context.running();
      context.sessions.send({
        session: id,
        text: "later",
        delivery: "queue",
        attachments: [file.id],
      });
      if (when === "missing") rmSync(context.path(file));
      else writeFileSync(context.path(file), "");
      context.attachments.prune();
      context.report({ type: "turn-ended", outcome: "done" });
      await tick();
      expect(context.items(id).at(-1)).toMatchObject({
        kind: "notice",
        text: expect.stringContaining("attachment"),
      });
      expect(context.sessions.queue({ session: id }).entries).toEqual([
        expect.objectContaining({ text: "later", attachments: [file] }),
      ]);
      expect(context.last().turnAttachments).toHaveLength(1);
      const [entry] = context.sessions.queue({ session: id }).entries;
      const retry = () => context.sessions.sendQueued({ session: id, entry: entry!.id });
      expect(refusalOf(retry)).toEqual({
        code: "failed",
        message: "The attachment could not be read",
      });
      writeFileSync(context.path(file), Buffer.alloc(file.size));
      retry();
      await tick();
      expect(context.last().turnAttachments.at(-1)).toEqual([context.handed(file)]);
    },
  );

  test("a missing file cannot be sent before pruning either", async () => {
    const context = attached();
    const file = context.pending();
    const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
    rmSync(context.path(file));
    expect(
      refusalOf(() => context.sessions.send({ session: id, text: "now", attachments: [file.id] }))
        .code,
    ).toBe("not_found");
    expect(context.stateOf(file)).toBe("pending");
  });

  test("a file reused before upgrade survives removal and pruning", async () => {
    const context = attached();
    const file = context.pending();
    const { sessions, clock, store, db } = context;
    const session = sessions.start({ project: projectId, agent: "test" }).session.id;
    sessions.send({ session, text: "original", attachments: [file.id] });
    await tick();
    const original = store.get(file.id);
    clock.advance(day);
    sessions.send({
      session,
      text: "reuse",
      delivery: "queue",
      again: true,
      attachments: [file.id],
    });
    const entry = sessions.queue({ session }).entries[0]!.id;
    await sessions.close();
    db.exec("DROP TABLE queued_sent_files");
    const next = setup({ db, clock, attachments: { dataDir: context.dataDir } });
    next.sessions.unqueue({ session, entry });
    clock.advance(60 * 60_000 + 1);
    next.attachments.prune();
    expect(existsSync(context.path(file))).toBe(true);
    expect(store.get(file.id)).toEqual(original);
  });

  test.each(["remove", "edit", "undo", "keep"])(
    "a reused file keeps its original sent lifetime after %s",
    async (action) => {
      const context = attached();
      const file = context.pending();
      const { sessions, clock, store } = context;
      const session = sessions.start({ project: projectId, agent: "test" }).session.id;
      sessions.send({ session, text: "original", attachments: [file.id] });
      await tick();
      const original = store.get(file.id);
      clock.advance(day);
      sessions.send({
        session,
        text: "reuse",
        delivery: "queue",
        again: true,
        attachments: [file.id],
      });
      expect(sessions.queue({ session }).entries[0]).toMatchObject({ reused: [file.id] });
      const entry = sessions.queue({ session }).entries[0]!.id;
      if (action === "keep")
        sessions.editQueued({ session, entry, text: "still here", attachments: [file.id] });
      if (action === "edit") sessions.editQueued({ session, entry, text: "without" });
      else sessions.unqueue({ session, entry, revision: action === "keep" ? 1 : 0 });
      if (action === "undo") {
        sessions.restoreQueued({ session, entry });
        sessions.unqueue({ session, entry });
      }
      context.report({ type: "turn-ended", outcome: "done" });
      await tick();
      clock.advance(60 * 60_000 + 1);
      context.attachments.prune();
      expect(existsSync(context.path(file))).toBe(true);
      expect(store.get(file.id)).toEqual(original);
    },
  );

  test("editing a reused file cannot add a different sent file", async () => {
    const context = attached();
    const first = context.pending();
    const other = context.pending();
    const { sessions } = context;
    const session = sessions.start({ project: projectId, agent: "test" }).session.id;
    sessions.send({ session, text: "original", attachments: [first.id, other.id] });
    await tick();
    sessions.send({
      session,
      text: "reuse",
      delivery: "queue",
      again: true,
      attachments: [first.id],
    });
    const entry = sessions.queue({ session }).entries[0]!.id;
    expect(
      refusalOf(() =>
        sessions.editQueued({ session, entry, text: "both", attachments: [first.id, other.id] }),
      ).code,
    ).toBe("already_sent");
    expect(sessions.queue({ session }).entries[0]?.attachments).toEqual([first]);
    sessions.unqueue({ session, entry });
    expect(context.stateOf(first)).toBe("sent");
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
