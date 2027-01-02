import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  encodeDataFrame,
  type Attachment,
  type QueueEntry,
  type TimelineItem,
} from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  known,
  refusal,
  waitForEmptyQueue,
  waitForTimeline,
  start,
  startSession,
  stop,
  timeline,
  useSessionServers,
} from "./test-session-server.ts";
import { type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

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

function statesOf(ids: readonly string[]): Record<string, string | undefined> {
  const all = stateById();
  return Object.fromEntries(ids.map((id) => [id, all[id]]));
}

describe("on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;
  let client: ProtocolClient;
  let project: string;

  beforeAll(async () => {
    server = await start();
    client = await connect();
    project = await addProject(client);
  });

  const open = () => startSession(client, "fake", project);

  test("uploading a file one byte over 50 MiB is refused at once, before any byte is stored", async () => {
    expect(
      await refusal(
        client.client.call("attachments.upload", {
          name: "huge.bin",
          size: 50 * mebibyte + 1,
          transfer: 1,
        }),
      ),
    ).toEqual({
      code: "invalid_params",
      message:
        "Invalid params for attachments.upload at params.size: Too big: expected number to be <=52428800",
    });
    expect(existsSync(attachmentsFolder())).toBe(false);
  });

  test("negotiated file and picture boundaries apply before a message is sent", async () => {
    const old = await connect(undefined, "large-attachments");
    await expect(
      old.client.call("attachments.upload", {
        transfer: 1,
        name: "big",
        size: 20 * mebibyte + 1,
      }),
    ).rejects.toMatchObject({ failure: { code: "invalid_params" } });
    await expect(upload(old, "over.png", png(5 * mebibyte + 1))).rejects.toMatchObject({
      failure: { code: "invalid_params" },
    });
    const picture = await upload(client, "at.png", png(10 * mebibyte));
    await expect(upload(client, "over.png", png(10 * mebibyte + 1))).rejects.toMatchObject({
      failure: { code: "invalid_params" },
    });
    const session = await open();
    await expect(send(old, session, "look", [picture.id])).rejects.toMatchObject({
      failure: { code: "invalid_params" },
    });
    const first = await upload(client, "one.mp4", text(50 * mebibyte));
    const second = await upload(client, "two.mp4", text(50 * mebibyte));
    const extra = await upload(client, "extra", text(1));
    await expect(send(client, session, "", [first.id, second.id, extra.id])).rejects.toMatchObject({
      failure: { code: "invalid_params" },
    });
    await send(client, session, "", [first.id, second.id]);
    await waitForEmptyQueue(client, session);
    expect(users(await items(client, session)).at(-1)?.attachments).toEqual([first, second]);
  });

  test("uploading a fifth upload while four are open is refused with too_many_uploads; its frames and those of a transfer nobody opened are skipped without a log line, and the four finish", async () => {
    const uploader = await connect();
    const logFrom = server.stderr().length;
    uploader.socket.write(encodeDataFrame(77, text(100)));
    await uploader.client.call("ping", {});
    const opened = [1, 2, 3, 4].map((transfer) =>
      uploader.client.call("attachments.upload", { name: `${transfer}.txt`, size: 10, transfer }),
    );
    expect(
      await refusal(
        uploader.client.call("attachments.upload", { name: "5.txt", size: 10, transfer: 5 }),
      ),
    ).toEqual({
      code: "too_many_uploads",
      message:
        "This connection is at its limit of 4 uploads. Wait for one to finish, then try again.",
    });
    uploader.socket.write(encodeDataFrame(5, text(10)));
    for (const transfer of [1, 2, 3, 4]) uploader.socket.write(encodeDataFrame(transfer, text(10)));
    const stored = await Promise.all(opened);
    expect(stored.map((result) => result.attachment.name)).toEqual([
      "1.txt",
      "2.txt",
      "3.txt",
      "4.txt",
    ]);
    const ids = stored.map(({ attachment }) => attachment.id);
    expect(statesOf(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, "pending"])));
    for (const id of ids) await logged(server, `Stored the attachment ${id}: file, 10 bytes`);
    expect(
      server
        .stderr()
        .slice(logFrom)
        .split("\n")
        .filter(
          (entry) =>
            entry !== "" &&
            !entry.startsWith("Stored ") &&
            !entry.startsWith("Created the attachments folder ") &&
            // A session of an earlier test on this server may still look for its pull request.
            !entry.startsWith("pullRequests.refresh on session "),
        ),
    ).toEqual([]);
  });

  test("sending only an attachment and empty text: the user item has empty text and the attachment, and the agent reads the bytes", async () => {
    const session = await open();
    const bytes = png(300);
    const image = await upload(client, "shot.png", bytes);
    await send(client, session, "", [image.id]);
    await waitForEmptyQueue(client, session);
    const list = await items(client, session);
    expect(users(list)).toEqual([expect.objectContaining({ text: "", attachments: [image] })]);
    expect(statesOf([image.id])).toEqual({ [image.id]: "sent" });
  });

  test("the attachments script gets the uploaded bytes on a send that starts a turn, a queued message and a steered one", async () => {
    const session = await open();
    const imageBytes = png(4000);
    const fileBytes = text(5000);
    const image = await upload(client, "a.png", imageBytes);
    const file = await upload(client, "b.txt", fileBytes);
    await send(client, session, "attachments", [image.id, file.id]);
    await waitForEmptyQueue(client, session);
    expect(agentTexts(await items(client, session))).toEqual([
      `${line(image, imageBytes)}\n${line(file, fileBytes)}`,
    ]);

    const queuedBytes = text(64);
    const queued = await upload(client, "queued.txt", queuedBytes);
    const steeredBytes = png(128);
    const steered = await upload(client, "steered.png", steeredBytes);
    await client.client.call("sessions.send", { session, text: "late-steer" });
    await waitForTimeline(
      session,
      async () =>
        agentTexts(await items(client, session)).includes("Waiting for a steered message.")
          ? true
          : undefined,
      60000,
      () => "Missing late-steer message",
    );
    await send(client, session, "attachments", [queued.id], "queue");
    expect(await queueOf(client, session)).toEqual([
      expect.objectContaining({ kind: "follow-up", attachments: [queued] }),
    ]);
    expect(statesOf([queued.id])).toEqual({ [queued.id]: "queued" });
    await send(client, session, "look", [steered.id], "steer");
    await waitForEmptyQueue(client, session);
    const list = await items(client, session);
    expect(agentTexts(list)).toContain(`Steered: look\n${line(steered, steeredBytes)}`);
    expect(agentTexts(list).at(-1)).toBe(line(queued, queuedBytes));
    expect(users(list).map((item) => item.attachments)).toEqual([
      [image, file],
      undefined,
      [steered],
      [queued],
    ]);
    const ids = [image.id, file.id, queued.id, steered.id];
    expect(statesOf(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, "sent"])));
  });

  test("an attachment goes along again only with a message that is sent again", async () => {
    const session = await open();
    const picture = await upload(client, "again.png", png(40));
    await send(client, session, "attachments", [picture.id]);
    await waitForEmptyQueue(client, session);
    const message = { session, text: "attachments", attachments: [picture.id] };
    await expect(client.client.call("sessions.send", message)).rejects.toMatchObject({
      failure: { code: "already_sent" },
    });
    await client.client.call("sessions.send", { ...message, again: true });
    await waitForEmptyQueue(client, session);
    expect(users(await items(client, session)).map((item) => item.attachments)).toEqual([
      [picture],
      [picture],
    ]);
    expect(statesOf([picture.id])).toEqual({ [picture.id]: "sent" });
  });

  test("an edit of a queued message keeps, drops and adds attachments, and a refused one changes nothing", async () => {
    const session = await open();
    const first = await upload(client, "one.txt", text(10));
    const second = await upload(client, "two.png", png(20));
    const third = await upload(client, "three.txt", text(30));
    await client.client.call("sessions.send", { session, text: "slow" });
    await send(client, session, "both", [first.id, second.id], "queue");
    const [entry] = await queueOf(client, session);
    const edit = (attachments: string[]) =>
      client.client.call("sessions.editQueued", {
        session,
        entry: entry?.id as string,
        text: "changed",
        attachments,
      });
    await expect(edit([second.id, "gone"])).rejects.toMatchObject({
      failure: { code: "not_found" },
    });
    expect(await queueOf(client, session)).toEqual([entry]);
    await edit([third.id, second.id]);
    expect(await queueOf(client, session)).toEqual([
      { ...entry, revision: 1, text: "changed", attachments: [third, second] },
    ]);
    expect(statesOf([first.id, second.id, third.id])).toEqual({
      [first.id]: "pending",
      [second.id]: "queued",
      [third.id]: "queued",
    });
    await client.client.call("sessions.stop", { session });
  });

  test("a hundred ordered files survive old readers, a queue edit and a refused edit", async () => {
    const session = await open();
    const files: Attachment[] = [];
    for (let i = 0; i < 100; i++) files.push(await upload(client, String(i), text(1)));
    const old = await connect(undefined, "large-attachments");
    const ids = files.map((file) => file.id);
    await expect(send(old, session, "", ids.slice(0, 11))).rejects.toMatchObject({
      failure: { code: "invalid_params" },
    });
    await client.client.call("sessions.send", { session, text: "slow" });
    await send(client, session, "", ids, "queue");
    const [short] = await queueOf(old, session);
    expect(short?.attachments).toEqual(files.slice(0, 10));
    expect(short?.text).toContain("90 more attachments");
    const edit = { session, entry: short!.id, text: "", attachments: ids.slice(0, 10) };
    await expect(old.client.call("sessions.editQueued", edit)).rejects.toMatchObject({
      failure: { code: "invalid_params" },
    });
    await client.client.call("sessions.editQueued", { ...edit, attachments: ids.reverse() });
    expect((await queueOf(client, session))[0]?.attachments).toEqual(files.reverse());
    await client.client.call("sessions.stop", { session });
  });

  test("two attachments queued during slow and then unqueued are pending again and can be sent", async () => {
    const session = await open();
    const first = await upload(client, "one.txt", text(10));
    const second = await upload(client, "two.png", png(20));
    await client.client.call("sessions.send", { session, text: "slow" });
    await send(client, session, "both", [first.id, second.id], "queue");
    const [entry] = await queueOf(client, session);
    expect(entry?.attachments).toEqual([first, second]);
    expect(statesOf([first.id, second.id])).toEqual({
      [first.id]: "queued",
      [second.id]: "queued",
    });
    const removal = { session, entry: entry?.id as string };
    await client.client.call("sessions.unqueue", removal);
    await client.client.call("sessions.restoreQueued", removal);
    expect(await queueOf(client, session)).toEqual([entry]);
    await client.client.call("sessions.unqueue", removal);
    expect(statesOf([first.id, second.id])).toEqual({
      [first.id]: "pending",
      [second.id]: "pending",
    });
    await client.client.call("sessions.stop", { session });
    expect((await entityData(client, "session", session)).state).toBe("stopped");
    await send(client, session, "again", [first.id, second.id]);
    await waitForEmptyQueue(client, session);
    expect(users(await items(client, session)).at(-1)).toMatchObject({
      text: "again",
      attachments: [first, second],
    });
  });
});

describe("on a server of its own", () => {
  useSessionServers();

  test("an attachment already sent is refused with already_sent, one whose file is gone is pruned at start and then not_found, and 101 are invalid_params", async () => {
    let server = await start();
    let client = await connect();
    const session = await startSession(client);
    const sent = await upload(client, "sent.txt", text(10));
    const gone = await upload(client, "gone.txt", text(10));
    await send(client, session, "first", [sent.id]);
    await waitForEmptyQueue(client, session);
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

    const eleven: Attachment[] = [];
    for (let i = 0; i < 11; i++) eleven.push(await upload(client, String(i), text(1)));
    expect(
      await refusal(
        send(
          client,
          session,
          "many",
          Array.from({ length: 101 }, (_, i) => eleven[i % eleven.length]!.id),
        ),
      ),
    ).toEqual({
      code: "invalid_params",
      message:
        "Invalid params for sessions.send at params.attachments: Too big: expected array to have <=100 items",
    });
    expect(new Set(Object.values(stateById()))).toEqual(new Set(["pending"]));
    await send(
      client,
      session,
      "",
      eleven.map((attachment) => attachment.id),
    );
    await waitForEmptyQueue(client, session);
    await stop(server);
    await start();
    const old = await connect(undefined, "large-attachments");
    expect(users(await items(old, session)).at(-1)).toMatchObject({
      text: expect.stringContaining("1 more attachment"),
      attachments: eleven.slice(0, 10),
    });
    expect(users(await items(await connect(), session)).at(-1)).toMatchObject({
      text: "",
      attachments: eleven,
    });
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
    await waitForEmptyQueue(client, session);
    expect(stateById()).toEqual({ [image.id]: "pending", [file.id]: "sent" });
  });
});
