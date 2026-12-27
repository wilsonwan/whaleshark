import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { Terminals } from "./terminals.ts";
import { TestClock } from "../test-sessions.ts";
import { HostConnection, type HostEvents } from "./host-connection.ts";
import { encodeHostMessage, preamble } from "./host-protocol.ts";

let root: string | undefined;
let server: Server | undefined;
const sockets: Socket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

async function silentHost(): Promise<string> {
  root = mkdtempSync(join(tmpdir(), "ws-"));
  const path = join(root, "terminals.sock");
  server = createServer((socket) => {
    sockets.push(socket);
    socket.write(preamble);
    socket.write(encodeHostMessage({ type: "hello", hostProtocol: 1, pid: 4321, terminals: [] }));
  });
  await new Promise<void>((resolve) => server!.listen(path, resolve));
  return path;
}

const events = (): HostEvents => ({
  hello: () => {},
  output: () => {},
  changed: () => {},
  lateCommand: () => {},
  closed: () => {},
});

test("an old host stays connected and refuses job creation before sending a request", async () => {
  await silentHost();
  const terminals = new Terminals({
    dataDir: root!,
    log: () => {},
    clock: new TestClock(),
    folder: async () => root!,
    environment: async () => ({}),
    shell: () => "/bin/sh",
    launch: () => {
      throw new Error("unexpected launch");
    },
  });
  try {
    await expect(
      terminals.create({ session: "s" }, { cols: 80, rows: 24 }, "user", undefined, "tests"),
    ).rejects.toMatchObject({
      code: errorCode.terminalsUnavailable,
      message: expect.stringContaining("jobs"),
    });
    expect(sockets[0]?.destroyed).toBe(false);
  } finally {
    terminals.stop();
  }
});

describe("a request to the terminal host", () => {
  test("fails with terminals_unavailable after 5 seconds without an answer, and logs one line", async () => {
    const clock = new TestClock();
    const log: string[] = [];
    const probe = await HostConnection.probe(await silentHost(), events(), clock, (line) =>
      log.push(line),
    );
    if (probe.kind !== "answered") throw new Error(`The host was ${probe.kind}`);
    let outcome: unknown;
    probe.connection.request({ op: "close", terminal: "t-1" }).then(
      () => (outcome = "answered"),
      (error: unknown) => (outcome = error),
    );
    clock.advance(4999);
    await new Promise((resolve) => setImmediate(resolve));
    expect(outcome).toBeUndefined();
    clock.advance(1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(outcome).toMatchObject({
      code: errorCode.terminalsUnavailable,
      message: "The terminal host did not answer within 5 seconds.",
    });
    expect(log).toEqual(["A request to the terminal host (close) timed out after 5 seconds"]);
    probe.connection.close();
  });
});

test("only the unanswered command waits, and a late refusal permits another try", async () => {
  const clock = new TestClock();
  const probe = await HostConnection.probe(await silentHost(), events(), clock, () => {});
  if (probe.kind !== "answered") throw new Error(`The host was ${probe.kind}`);
  const run = (session: string) =>
    probe.connection.request({
      op: "create",
      target: { session },
      name: "Build",
      command: { name: "Build", line: "make" },
      startedBy: "user",
      shell: "/bin/sh",
      folder: "/",
      env: {},
      cols: 80,
      rows: 24,
    });
  const refuse = (id: number) =>
    sockets[0]!.write(
      encodeHostMessage({
        type: "reply",
        id,
        error: { code: "not_allowed", message: "Refused" },
      }),
    );
  const first = run("a");
  clock.advance(5000);
  await expect(first).rejects.toMatchObject({ code: errorCode.terminalsUnavailable });
  await expect(run("a")).rejects.toThrow("Still waiting");
  const other = run("b");
  refuse(1);
  refuse(2);
  await expect(other).rejects.toThrow("Refused");
  const retry = run("a");
  refuse(3);
  await expect(retry).rejects.toThrow("Refused");
  probe.connection.close();
});
