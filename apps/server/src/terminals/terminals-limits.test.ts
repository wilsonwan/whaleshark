import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { errorCode, maxTerminalInputBytes, type Terminal } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { folder, refusal, root } from "../test-session-server.ts";
import {
  addProject,
  attach,
  createTerminal,
  input,
  startTerminalServer,
  terminalClient,
  useTerminalServers,
} from "./test-terminal-server.ts";
import { until } from "./test-terminals.ts";

vi.setConfig({ testTimeout: 180_000 });

useTerminalServers();

const maxTerminalsPerTarget = 8;
const maxTerminals = 32;
const maxConnectionAttachments = 16;
const maxServerAttachments = 256;
const maxTerminalFrameBytes = 64 * 1024;
const maxWaitingInput = 1024 * 1024;
const maxHeldTerminalOutput = 1024 * 1024;

describe("the limits of terminals", () => {
  test(`a target holds ${maxTerminalsPerTarget} terminals and the machine ${maxTerminals}, exited ones included`, async () => {
    await startTerminalServer();
    const client = await terminalClient();
    const projects: string[] = [];
    for (let i = 0; i < maxTerminals / maxTerminalsPerTarget; i++) {
      const path = join(root, `project-${i}`);
      mkdirSync(path);
      projects.push(await addProject(client, path));
    }
    const [first] = projects as [string];
    const created: Terminal[] = [];
    for (let i = 0; i < maxTerminalsPerTarget; i++) {
      created.push(await createTerminal(client, { project: first }));
    }
    await client.client.call("terminals.list", { watch: true });
    await input(client, created[0]!.id, "exit 0\r");
    await client.waitForEvent(
      "terminals.changed",
      ({ terminal }) => terminal.id === created[0]!.id && terminal.state === "exited",
    );
    expect(await refusal(createTerminal(client, { project: first }))).toEqual({
      code: errorCode.tooManyTerminals,
      message: `This project already has ${maxTerminalsPerTarget} terminals, its most. Close one first.`,
    });

    for (const project of projects.slice(1)) {
      for (let i = 0; i < maxTerminalsPerTarget; i++) await createTerminal(client, { project });
    }
    const session = (await client.client.call("sessions.start", { project: first, agent: "fake" }))
      .session.id;
    expect(await refusal(createTerminal(client, { session }))).toEqual({
      code: errorCode.tooManyTerminals,
      message: `The machine already has ${maxTerminals} terminals, its most. Close one first.`,
    });
    await client.client.call("terminals.close", { terminal: created[1]!.id });
    await createTerminal(client, { session });
  });

  test(`a connection holds ${maxConnectionAttachments} terminal transfers`, async () => {
    await startTerminalServer();
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const terminal = await createTerminal(client, { project });
    for (let transfer = 1; transfer <= maxConnectionAttachments; transfer++) {
      await attach(client, terminal.id, transfer);
    }
    expect(
      await refusal(
        client.client.call("terminals.attach", {
          terminal: terminal.id,
          transfer: maxConnectionAttachments + 1,
        }),
      ),
    ).toEqual({
      code: errorCode.tooManyAttachments,
      message: `This connection already has ${maxConnectionAttachments} terminal transfers, its most.`,
    });
    const other = await terminalClient();
    await attach(other, terminal.id, 1);
    await client.client.call("terminals.detach", { transfer: 1 });
    await attach(client, terminal.id, maxConnectionAttachments + 1);
  });

  test(`the server holds ${maxServerAttachments} terminal transfers`, async () => {
    await startTerminalServer();
    const first = await terminalClient();
    const project = await addProject(first, folder);
    const terminal = await createTerminal(first, { project });
    const clients = [first];
    while (clients.length < maxServerAttachments / maxConnectionAttachments) {
      clients.push(await terminalClient());
    }
    for (const client of clients) {
      for (let transfer = 1; transfer <= maxConnectionAttachments; transfer++) {
        await client.client.call("terminals.attach", { terminal: terminal.id, transfer });
      }
    }
    const last = await terminalClient();
    expect(
      await refusal(last.client.call("terminals.attach", { terminal: terminal.id, transfer: 1 })),
    ).toEqual({
      code: errorCode.tooManyAttachments,
      message: `The server already has ${maxServerAttachments} terminal transfers, its most.`,
    });
    first.close();
    const freedBy = Date.now() + 10_000;
    for (;;) {
      const attached = await last.client
        .call("terminals.attach", { terminal: terminal.id, transfer: 1 })
        .then(
          () => true,
          () => false,
        );
      if (attached) break;
      if (Date.now() > freedBy) throw new Error("No transfer came free");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });

  test("a terminal whose shell takes no input holds 1 MiB of it, then refuses more", async () => {
    await startTerminalServer();
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const terminal = await createTerminal(client, { project });
    await attach(client, terminal.id, 1);
    await input(client, terminal.id, "stop\r");
    await client.waitForText(1, "got stop");
    const piece = `${"x".repeat(63)}\n`.repeat(maxTerminalInputBytes / 64);
    let taken = 0;
    for (;;) {
      const outcome = await input(client, terminal.id, piece).then(
        () => undefined,
        (error: unknown) => error,
      );
      if (outcome !== undefined) {
        expect(await refusal(Promise.reject(outcome))).toEqual({
          code: errorCode.terminalBusy,
          message:
            "The terminal already holds 1 MiB of input it has not taken, so it took none of this.",
        });
        break;
      }
      taken += piece.length;
      expect(taken).toBeLessThan(4 * maxWaitingInput);
    }
    // The pseudo-terminal itself takes some input before the host holds any: Linux's buffer of a
    // pseudo-terminal and its line discipline together, measured below 128 KiB. The input is in
    // lines, because Linux discards a line past its 4 KiB rather than hold it.
    expect(taken).toBeGreaterThanOrEqual(maxWaitingInput);
    expect(taken).toBeLessThanOrEqual(maxWaitingInput + 128 * 1024);
  });

  test("a client that stops reading gets no output past 1 MiB, then a resync, while another connection is answered", async () => {
    await startTerminalServer();
    const slow = await terminalClient();
    const watcher = await terminalClient();
    const project = await addProject(slow, folder);
    const terminal = await createTerminal(slow, { project });
    await attach(slow, terminal.id, 1);
    const ping = async () => {
      expect(await watcher.client.call("ping", {})).toEqual({});
    };
    const offset = async () =>
      (await watcher.client.call("terminals.list", {})).terminals[0]!.offset;

    await input(slow, terminal.id, "held-flood\r");
    await slow.waitForText(1, "waiting for release");
    expect(slow.received(1)).toBeGreaterThan(4 * maxTerminalFrameBytes);
    slow.counted.add(1);
    slow.socket.pause();
    const before = slow.dataBytes;
    const pausedAt = await offset();
    await ping();
    expect(await offset()).toBe(pausedAt);
    await input(watcher, terminal.id, "continue\r");
    for (;;) {
      await ping();
      if ((await offset()) - pausedAt > 16 * maxHeldTerminalOutput) break;
    }
    slow.socket.resume();
    const resync = await slow.waitForEvent("terminals.resync", ({ transfer }) => transfer === 1);
    // What reached the client before the resync is what the server held for it, at most 1 MiB and
    // one frame, and what the two ends' socket buffers held, which Linux keeps below 512 KiB for a
    // local stream socket by default.
    expect(resync.dataBefore - before).toBeLessThanOrEqual(
      maxHeldTerminalOutput + maxTerminalFrameBytes + 512 * 1024,
    );
    expect(resync.data.offset).toBeGreaterThan(pausedAt);
    const afterResync = slow.received(1);
    await until(
      () => slow.received(1) > afterResync + resync.data.snapshotBytes + 4 * maxTerminalFrameBytes,
      "the output after the resync",
    );
    await ping();
    expect(slow.largestFrame).toBeLessThanOrEqual(maxTerminalFrameBytes);
    expect(slow.largestFrame).toBeGreaterThan(maxTerminalFrameBytes / 2);
  });
});
