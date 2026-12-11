import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  encodeDataFrame,
  type Attachment,
  type QueueEntry,
  type TimelineItem,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  connect,
  dataDir,
  entityData,
  known,
  refusal,
  sleep,
  start,
  startSession,
  stop,
  timeline,
  useSessionServers,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

const mebibyte = 1024 * 1024;
const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function png(size: number): Buffer {
  const bytes = Buffer.alloc(size, 7);
  bytes.set(pngSignature);
  return bytes;
}

const text = (size: number) => Buffer.alloc(size, "a");

const attachmentsFolder = () => join(dataDir, "attachments");

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function upload(client: ProtocolClient, name: string, bytes: Uint8Array) {
  return (await client.client.upload({ name, bytes })).attachment;
}

function storedFile(attachment: Attachment): string {
  const folder = join(attachmentsFolder(), attachment.id);
  const [file] = readdirSync(folder);
  return join(folder, file ?? "");
}

const partials = () =>
  existsSync(attachmentsFolder())
    ? readdirSync(attachmentsFolder()).filter((entry) => entry.endsWith(".part"))
    : [];

async function until(done: () => boolean | Promise<boolean>, what: string, timeoutMs = 60_000) {
  const begun = Date.now();
  while (!(await done())) {
    if (Date.now() - begun > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

const send = (
  client: ProtocolClient,
  session: string,
  message: string,
  attachments: readonly string[],
  delivery?: "start" | "queue" | "steer",
) =>
  client.client.call("sessions.send", {
    session,
    text: message,
    attachments: [...attachments],
    ...(delivery === undefined ? {} : { delivery }),
  });

const queueOf = async (client: ProtocolClient, session: string): Promise<QueueEntry[]> =>
  (await client.client.call("sessions.queue", { session })).entries;

const items = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));

const users = (list: TimelineItem[]) => known(list).filter((item) => item.kind === "user");

const agentTexts = (list: TimelineItem[]) =>
  known(list).flatMap((item) => (item.kind === "agent" ? [item.text] : []));

const settled = (client: ProtocolClient, session: string) =>
  until(async () => {
    const data = await entityData(client, "session", session);
    return data.state === "done" && data.queue?.count === 0;
  }, `session ${session} to be done with an empty queue`);

const line = (attachment: Attachment, bytes: Uint8Array) =>
  `${attachment.kind} ${attachment.name} ${attachment.size} ${sha256(bytes)}`;

function stateById(): Record<string, string> {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT id, state FROM attachments").all();
    return Object.fromEntries(rows.map((row) => [String(row.id), String(row.state)]));
  } finally {
    db.close();
  }
}

const escaped = (line: string) => line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Waits until stderr holds the line: a reply on the socket can arrive before it. */
const logged = (server: ServerProcess, line: string | RegExp) =>
  server.waitForLog(typeof line === "string" ? new RegExp(`^${escaped(line)}$`, "m") : line);

const uploadLogs = (server: ServerProcess) =>
  server
    .stderr()
    .split("\n")
    .filter((entry) =>
      /^(Stored the attachment|The upload of attachment|Pruned the attachments|Removed \d+ sent|Skipped .*data frame)/.test(
        entry,
      ),
    );

describe("uploading", () => {
  test("the kind comes from the bytes, the name has its slash and line break replaced, and the files keep the folder's modes", async () => {
    const server = await start();
    const client = await connect();
    const image = png(2048);
    const notes = await upload(client, "notes.txt", image);
    expect(notes).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      kind: "image",
      name: "notes.txt",
      size: 2048,
      mediaType: "image/png",
    });
    const photo = await upload(client, "photo.png", text(100));
    expect(photo).toMatchObject({ kind: "file", name: "photo.png", mediaType: null });
    const odd = await upload(client, "a/b\nc.txt", text(10));
    expect(odd.name).toBe("a_b_c.txt");
    expect(storedFile(odd)).toBe(join(attachmentsFolder(), odd.id, "a_b_c.txt"));
    expect(readFileSync(storedFile(notes))).toEqual(image);

    expect(statSync(attachmentsFolder()).mode & 0o777).toBe(0o700);
    for (const attachment of [notes, photo, odd]) {
      expect(statSync(join(attachmentsFolder(), attachment.id)).mode & 0o777).toBe(0o700);
      expect(statSync(storedFile(attachment)).mode & 0o777).toBe(0o600);
    }
    await logged(server, `Stored the attachment ${odd.id}: file, 10 bytes`);
    expect(uploadLogs(server)).toEqual([
      `Stored the attachment ${notes.id}: image, 2048 bytes`,
      `Stored the attachment ${photo.id}: file, 100 bytes`,
      `Stored the attachment ${odd.id}: file, 10 bytes`,
    ]);
  });

  test("a 6 MiB PNG is refused with the image limit and a 6 MiB text file is stored; a 0-byte file needs no frame", async () => {
    const server = await start();
    const client = await connect();
    expect(await refusal(upload(client, "big.png", png(6 * mebibyte)))).toEqual({
      code: "invalid_params",
      message: "An image is at most 5 MiB",
    });
    expect(partials()).toEqual([]);
    const big = await upload(client, "big.txt", text(6 * mebibyte));
    expect(big).toMatchObject({ kind: "file", size: 6 * mebibyte });
    expect(statSync(storedFile(big)).size).toBe(6 * mebibyte);

    const empty = await client.client.call("attachments.upload", {
      name: "empty.txt",
      size: 0,
      transfer: 5,
    });
    expect(empty.attachment).toMatchObject({ kind: "file", size: 0, mediaType: null });
    expect(statSync(storedFile(empty.attachment)).size).toBe(0);
    await logged(server, `Stored the attachment ${empty.attachment.id}: file, 0 bytes`);
    expect(uploadLogs(server)).toEqual([
      expect.stringMatching(/^The upload of attachment \S+ failed: it is an image over the limit$/),
      `Stored the attachment ${big.id}: file, ${6 * mebibyte} bytes`,
      `Stored the attachment ${empty.attachment.id}: file, 0 bytes`,
    ]);
  });

  test("a 21 MiB file is refused at once, before any byte is stored", async () => {
    await start();
    const client = await connect();
    expect(
      await refusal(
        client.client.call("attachments.upload", {
          name: "huge.bin",
          size: 21 * mebibyte,
          transfer: 1,
        }),
      ),
    ).toEqual({
      code: "invalid_params",
      message:
        "Invalid params for attachments.upload at params.size: Too big: expected number to be <=20971520",
    });
    expect(existsSync(attachmentsFolder())).toBe(false);
  });

  test("an upload declared as 1,000 bytes that sends 1,500 is refused, stores nothing, and its later frames are skipped without a log line", async () => {
    const server = await start();
    const client = await connect();
    const reply = client.client.call("attachments.upload", {
      name: "over.txt",
      size: 1000,
      transfer: 9,
    });
    client.socket.write(encodeDataFrame(9, text(1500)));
    expect(await refusal(reply)).toEqual({
      code: "invalid_params",
      message: "The upload sent more bytes than it declared",
    });
    client.socket.write(encodeDataFrame(9, text(10)));
    await client.client.call("ping", {});
    expect(readdirSync(attachmentsFolder())).toEqual([]);
    expect(stateById()).toEqual({});
    await logged(
      server,
      /^The upload of attachment \S+ failed: it sent more bytes than it declared$/m,
    );
    expect(uploadLogs(server)).toEqual([
      expect.stringMatching(
        /^The upload of attachment \S+ failed: it sent more bytes than it declared$/,
      ),
    ]);
  });

  test("a fifth upload while four are open is refused with too_many_uploads, its frames are skipped, and the four finish", async () => {
    const server = await start();
    const client = await connect();
    const open = [1, 2, 3, 4].map((transfer) =>
      client.client.call("attachments.upload", { name: `${transfer}.txt`, size: 10, transfer }),
    );
    expect(
      await refusal(
        client.client.call("attachments.upload", { name: "5.txt", size: 10, transfer: 5 }),
      ),
    ).toEqual({
      code: "too_many_uploads",
      message: "This connection already has 4 uploads open, its most",
    });
    client.socket.write(encodeDataFrame(5, text(10)));
    for (const transfer of [1, 2, 3, 4]) client.socket.write(encodeDataFrame(transfer, text(10)));
    const stored = await Promise.all(open);
    expect(stored.map((result) => result.attachment.name)).toEqual([
      "1.txt",
      "2.txt",
      "3.txt",
      "4.txt",
    ]);
    expect(Object.keys(stateById())).toHaveLength(4);
    for (const { attachment } of stored) {
      await logged(server, `Stored the attachment ${attachment.id}: file, 10 bytes`);
    }
    expect(uploadLogs(server).filter((entry) => !entry.startsWith("Stored "))).toEqual([]);
  });

  test("a data frame on a transfer nobody opened is skipped without a log line", async () => {
    const server = await start();
    const client = await connect();
    const before = server.stderr().length;
    client.socket.write(encodeDataFrame(77, text(100)));
    await client.client.call("ping", {});
    expect(existsSync(attachmentsFolder())).toBe(false);
    const after = await upload(client, "after.txt", text(1));
    const line = `Stored the attachment ${after.id}: file, 1 bytes`;
    await logged(server, line);
    expect(
      server
        .stderr()
        .slice(before)
        .split("\n")
        .filter((entry) => entry !== "" && !entry.startsWith("Created the attachments folder ")),
    ).toEqual([line]);
  });

  test("a connection lost during an upload leaves no partial file, and the server goes on", async () => {
    const server = await start();
    const client = await connect();
    void client.client
      .call("attachments.upload", { name: "half.txt", size: 100, transfer: 3 })
      .catch(() => {});
    client.socket.write(encodeDataFrame(3, text(50)));
    await until(
      () =>
        partials().length === 1 &&
        statSync(join(attachmentsFolder(), partials()[0] ?? "")).size === 50,
      "the partial file to hold 50 bytes",
    );
    client.close();
    await server.waitForLog(/^The upload of attachment \S+ failed: its connection closed$/m);
    expect(partials()).toEqual([]);
    const other = await connect();
    await other.client.call("ping", {});
    expect(stateById()).toEqual({});
  });

  test("a server killed during an upload leaves a partial file that the next start removes", async () => {
    const server = await start();
    const client = await connect();
    void client.client
      .call("attachments.upload", { name: "half.txt", size: 100, transfer: 3 })
      .catch(() => {});
    client.socket.write(encodeDataFrame(3, text(50)));
    await until(
      () =>
        partials().length === 1 &&
        statSync(join(attachmentsFolder(), partials()[0] ?? "")).size === 50,
      "the partial file to hold 50 bytes",
    );
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10_000, "the server to exit");
    expect(partials()).toHaveLength(1);

    const next = await start();
    expect(partials()).toEqual([]);
    expect(readdirSync(attachmentsFolder())).toEqual([]);
    expect(uploadLogs(next)).toEqual([
      "Pruned the attachments: 0 pending past an hour, 0 sent past 30 days, 0 of queue entries that are gone, 0 whose file was gone, 0 folders and 1 partial uploads that no attachment names",
    ]);
  });

  test("a full disk fails the upload with storage_full, leaves no partial file, and the server answers ping on another connection", async () => {
    const server = await start("disk-full");
    const client = await connect();
    const other = await connect();
    expect(await refusal(upload(client, "notes.txt", text(100)))).toEqual({
      code: "storage_full",
      message: "The disk is full, so the attachment could not be stored",
    });
    expect(partials()).toEqual([]);
    expect(stateById()).toEqual({});
    await other.client.call("ping", {});
    await client.client.call("ping", {});
    await logged(server, /^The upload of attachment \S+ failed: writing its file failed: /m);
    expect(uploadLogs(server)).toEqual([
      expect.stringMatching(
        /^The upload of attachment \S+ failed: writing its file failed: .*no space left on device/i,
      ),
    ]);
  });
});

describe("sending with attachments", () => {
  test("only an attachment and empty text: the user item has empty text and the attachment, and the agent reads the bytes", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    const bytes = png(300);
    const image = await upload(client, "shot.png", bytes);
    await send(client, session, "", [image.id]);
    await settled(client, session);
    const list = await items(client, session);
    expect(users(list)).toEqual([expect.objectContaining({ text: "", attachments: [image] })]);
    expect(stateById()).toEqual({ [image.id]: "sent" });
  });

  test("the attachments script gets the uploaded bytes on a send that starts a turn, a queued message and a steered one", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    const imageBytes = png(4000);
    const fileBytes = text(5000);
    const image = await upload(client, "a.png", imageBytes);
    const file = await upload(client, "b.txt", fileBytes);
    await send(client, session, "attachments", [image.id, file.id]);
    await settled(client, session);
    expect(agentTexts(await items(client, session))).toEqual([
      `${line(image, imageBytes)}\n${line(file, fileBytes)}`,
    ]);

    const queuedBytes = text(64);
    const queued = await upload(client, "queued.txt", queuedBytes);
    await client.client.call("sessions.send", { session, text: "steps" });
    await send(client, session, "attachments", [queued.id], "queue");
    expect(await queueOf(client, session)).toEqual([
      expect.objectContaining({ kind: "follow-up", attachments: [queued] }),
    ]);
    expect(stateById()[queued.id]).toBe("queued");
    await settled(client, session);
    expect(agentTexts(await items(client, session)).at(-1)).toBe(line(queued, queuedBytes));

    const steeredBytes = png(128);
    const steered = await upload(client, "steered.png", steeredBytes);
    await client.client.call("sessions.send", { session, text: "late-steer" });
    await until(
      async () =>
        agentTexts(await items(client, session)).includes("Waiting for a steered message."),
      "late-steer's message",
    );
    await send(client, session, "look", [steered.id], "steer");
    await settled(client, session);
    const list = await items(client, session);
    expect(agentTexts(list)).toContain(`Steered: look\n${line(steered, steeredBytes)}`);
    expect(users(list).map((item) => item.attachments)).toEqual([
      [image, file],
      undefined,
      [queued],
      undefined,
      [steered],
    ]);
    expect(Object.values(stateById())).toEqual(["sent", "sent", "sent", "sent"]);
  });

  test("two attachments queued during slow and then unqueued are pending again and can be sent", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    const first = await upload(client, "one.txt", text(10));
    const second = await upload(client, "two.png", png(20));
    await client.client.call("sessions.send", { session, text: "slow" });
    await send(client, session, "both", [first.id, second.id], "queue");
    const [entry] = await queueOf(client, session);
    expect(entry?.attachments).toEqual([first, second]);
    expect(stateById()).toEqual({ [first.id]: "queued", [second.id]: "queued" });
    await client.client.call("sessions.unqueue", { session, entry: entry?.id as string });
    expect(stateById()).toEqual({ [first.id]: "pending", [second.id]: "pending" });
    await client.client.call("sessions.stop", { session });
    expect((await entityData(client, "session", session)).state).toBe("stopped");
    await send(client, session, "again", [first.id, second.id]);
    await settled(client, session);
    expect(users(await items(client, session)).at(-1)).toMatchObject({
      text: "again",
      attachments: [first, second],
    });
  });

  test("an attachment steered during deaf-steer stays queued while the steer turns into a follow-up, and is sent when it drains", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    const bytes = text(77);
    const file = await upload(client, "late.txt", bytes);
    await client.client.call("sessions.send", { session, text: "deaf-steer" });
    await send(client, session, "attachments", [file.id], "steer");
    expect(await queueOf(client, session)).toEqual([
      expect.objectContaining({ kind: "steer", attachments: [file] }),
    ]);
    expect(stateById()).toEqual({ [file.id]: "queued" });
    await settled(client, session);
    const list = await items(client, session);
    expect(users(list).at(-1)).toMatchObject({ text: "attachments", attachments: [file] });
    expect(agentTexts(list).at(-1)).toBe(line(file, bytes));
    expect(stateById()).toEqual({ [file.id]: "sent" });
  });

  test("an attachment already sent is refused with already_sent, one whose file is gone is pruned at start and then not_found, and 11 are invalid_params", async () => {
    let server = await start();
    let client = await connect();
    const session = await startSession(client);
    const sent = await upload(client, "sent.txt", text(10));
    const gone = await upload(client, "gone.txt", text(10));
    await send(client, session, "first", [sent.id]);
    await settled(client, session);
    expect(await refusal(send(client, session, "again", [sent.id]))).toEqual({
      code: "already_sent",
      message: `The attachment "${sent.id}" is already on a message`,
    });

    await stop(server);
    rmSync(storedFile(gone));
    rmSync(storedFile(sent));
    server = await start();
    client = await connect();
    expect(stateById()).toEqual({});
    expect(await refusal(send(client, session, "gone", [gone.id]))).toEqual({
      code: "not_found",
      message: `No attachment has the id "${gone.id}"`,
    });
    expect(users(await items(client, session))).toEqual([
      expect.objectContaining({ text: "first", attachments: [sent] }),
    ]);
    expect(uploadLogs(server)).toEqual([
      "Pruned the attachments: 0 pending past an hour, 0 sent past 30 days, 0 of queue entries that are gone, 2 whose file was gone, 0 folders and 0 partial uploads that no attachment names",
    ]);

    const eleven = await Promise.all(
      Array.from({ length: 11 }, (_, index) => upload(client, `${index}.txt`, text(1))),
    );
    expect(
      await refusal(
        send(
          client,
          session,
          "many",
          eleven.map((attachment) => attachment.id),
        ),
      ),
    ).toEqual({
      code: "invalid_params",
      message:
        "Invalid params for sessions.send at params.attachments: Too big: expected array to have <=10 items",
    });
    expect(new Set(Object.values(stateById()))).toEqual(new Set(["pending"]));
  });

  test("Claude Code declares neither images nor files, and a send with an attachment to it is unsupported", async () => {
    await start();
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "claudecode")?.capabilities).toMatchObject({
      images: false,
      files: false,
    });
    const session = await startSession(client, "claudecode");
    const file = await upload(client, "notes.txt", text(10));
    expect(await refusal(send(client, session, "read this", [file.id]))).toEqual({
      code: "unsupported",
      message: 'The agent "claudecode" does not take files',
    });
    expect(await items(client, session)).toEqual([]);
    expect(stateById()).toEqual({ [file.id]: "pending" });
  });

  test("an image to an agent that takes only files is unsupported and changes nothing", async () => {
    await start("files-only");
    const client = await connect();
    const session = await startSession(client, "filesonly");
    const image = await upload(client, "shot.png", png(100));
    const file = await upload(client, "notes.txt", text(10));
    expect(await refusal(send(client, session, "look", [file.id, image.id]))).toEqual({
      code: "unsupported",
      message: 'The agent "filesonly" does not take images',
    });
    expect(await items(client, session)).toEqual([]);
    expect(stateById()).toEqual({ [image.id]: "pending", [file.id]: "pending" });
    await send(client, session, "attachments", [file.id]);
    await settled(client, session);
    expect(stateById()).toEqual({ [image.id]: "pending", [file.id]: "sent" });
  });
});

describe("the migration", () => {
  test("a database at the version before attachments is backed up and migrated", async () => {
    await stop(await start("real-ten"));
    const server = await start();
    expect(server.stderr()).toContain("Running migration 11: add the attachments table");
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v10-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0] ?? ""), {
      readOnly: true,
    });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(10);
    backup.close();
    const client = await connect();
    const file = await upload(client, "notes.txt", text(10));
    expect(stateById()).toEqual({ [file.id]: "pending" });
  });
});
