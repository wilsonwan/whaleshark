import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { encodeMessage, preamble, protocolMajor, maxUploadUnsentBytes } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { listenWindows, endpointPath } from "../../../packages/local-server/src/local-server.ts";
import { standIn } from "../../../packages/local-server/src/test-system.ts";
import { dataDirFromArgs, displayPath, socketPathFor } from "./data-dir";
import { ServerConnection, type Carrier, type CarrierEvents } from "./server-connection";
import { maxSocketPathBytes, socketCarrier } from "./socket-carrier";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "ws-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

function outcome(path: string) {
  return new Promise<{ kind: string; code?: string; message?: string }>((resolve) => {
    const events: CarrierEvents = {
      connected: () => {
        resolve({ kind: "connected" });
        carrier.close();
      },
      failed: (failure) => resolve({ kind: "failed", ...failure }),
      data: () => {},
      closed: () => {},
    };
    const carrier = socketCarrier(dirname(path))(events);
  });
}

describe("the socket carrier", () => {
  test("reports a regular file at the socket's path as not a socket", async () => {
    const path = join(folder, "server.sock");
    await writeFile(path, "not a socket");
    expect(await outcome(path)).toMatchObject({
      kind: "failed",
      code: "ENOTSOCK",
      message: `${path} is not a socket`,
    });
  });

  test("reports a path over the system's limit as too long, without connecting", async () => {
    const path = join(folder, "a".repeat(maxSocketPathBytes), "server.sock");
    const result = await outcome(path);
    expect(result).toMatchObject({ kind: "failed", code: "ENAMETOOLONG" });
    expect(result.message).toContain("too long");
  });

  test("reports queued bytes until the socket drains", async () => {
    const path = join(folder, "server.sock");
    const server = createServer((socket) => socket.resume());
    await new Promise<void>((resolve) => server.listen(path, resolve));
    let queued = 0;
    let carrier!: Carrier;
    try {
      await new Promise<void>((resolve, reject) => {
        carrier = socketCarrier(folder)({
          connected: () => {
            carrier.write(new Uint8Array(maxUploadUnsentBytes));
            queued = carrier.unsentBytes();
          },
          drained: resolve,
          data: () => {},
          failed: reject,
          closed: () => reject(new Error("Socket closed before draining")),
        });
      });
      expect(queued).toBeGreaterThan(0);
      expect(carrier.unsentBytes()).toBe(0);
    } finally {
      carrier.close();
      server.close();
    }
  });
});

describe("the data folder", () => {
  test("is ~/.whaleshark unless --data-dir gives one, resolved against the working folder", () => {
    expect(dataDirFromArgs(["electron", "."], "/work", "/home/u")).toBe("/home/u/.whaleshark");
    expect(dataDirFromArgs(["--data-dir=/srv/ws"], "/work", "/home/u")).toBe("/srv/ws");
    expect(dataDirFromArgs(["--data-dir=dev/ws"], "/work", "/home/u")).toBe("/work/dev/ws");
    expect(socketPathFor("/srv/ws")).toBe("/srv/ws/server.sock");
  });

  test("a --data-dir switch with no path is an error, never the default folder", () => {
    for (const arg of ["--data-dir=", "--data-dir=  ", "--data-dir"]) {
      expect(() => dataDirFromArgs([arg], "/work", "/home/u")).toThrow("--data-dir= needs a path");
    }
    expect(() =>
      dataDirFromArgs(["--data-dir=/srv/ws", "--data-dir="], "/work", "/home/u"),
    ).toThrow();
  });

  test("shows the home folder as ~", () => {
    expect(displayPath("/home/u/.whaleshark/server.sock", "/home/u")).toBe(
      "~/.whaleshark/server.sock",
    );
    expect(displayPath("/home/user2/server.sock", "/home/u")).toBe("/home/user2/server.sock");
    expect(displayPath("/srv/server.sock", "/")).toBe("/srv/server.sock");
  });
});

describe("Windows socket carrier", () => {
  const dataDir = "D:\\private";
  const path = endpointPath(dataDir, "win32");

  test("queues bytes through authentication, drains and finds the new pipe on reconnect", async () => {
    const { system } = standIn();
    const open = socketCarrier(dataDir, undefined, system);
    const dial = vi.spyOn(system, "connect");
    for (const value of [1, 2]) {
      const listener = await listenWindows(dataDir, system, (socket) => socket.pipe(socket));
      const bytes = Buffer.alloc(128 * 1024, value);
      const chunks: Buffer[] = [];
      const connected = vi.fn();
      let carrier!: Carrier;
      let drain!: () => void;
      const drained = new Promise<void>((resolve) => {
        drain = resolve;
      });
      const echoed = new Promise<void>((resolve, reject) => {
        carrier = open({
          connected,
          data: (chunk) => {
            chunks.push(Buffer.from(chunk));
            if (Buffer.concat(chunks).length >= bytes.length) resolve();
          },
          failed: reject,
          closed: () => reject(new Error("Closed before echo")),
          drained: drain,
        });
      });
      carrier.write(bytes);
      expect(connected).not.toHaveBeenCalled();
      expect(carrier.unsentBytes()).toBe(bytes.length);
      await Promise.all([echoed, drained]);
      expect(connected).toHaveBeenCalledOnce();
      expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
      expect(carrier.unsentBytes()).toBe(0);
      carrier.close();
      listener.close();
    }
    expect(dial.mock.calls[0][0]).not.toBe(dial.mock.calls[1][0]);
  });

  test("distinguishes a stopped server from denied access without disclosing the address", async () => {
    const { system } = standIn();
    const open = socketCarrier(dataDir, undefined, system);
    const failure = () =>
      new Promise((resolve) =>
        open({ connected: vi.fn(), failed: resolve, data: vi.fn(), closed: vi.fn() }),
      );
    expect(await failure()).toMatchObject({ code: "ENOENT" });
    const listener = await listenWindows(dataDir, system, vi.fn());
    system.connect = (name) => {
      throw Object.assign(new Error(name), { code: "EACCES" });
    };
    expect(await failure()).toEqual({
      code: "EACCES",
      message: "Cannot connect to " + path + " (EACCES)",
    });
    listener.close();
  });

  test("authentication precedes hello and a bad proof stays private across retries", async () => {
    const { system, records } = standIn();
    const log = vi.fn();
    const server = new ServerConnection({
      app: { name: "whaleshark-desktop", version: "1.0.0" },
      socket: path,
      openCarrier: socketCarrier(dataDir, path, system),
      log,
    });
    const accept = vi.fn((line: import("node:net").Socket) => {
      line.write(preamble);
      line.write(
        encodeMessage({
          type: "hello",
          protocol: protocolMajor,
          features: [],
          app: { name: "whaleshark-server", version: "1.0.0" },
        }),
      );
      line.resume();
    });
    const first = await listenWindows(dataDir, system, accept);
    const record = records.get(path)!;
    const saved = JSON.parse(record.text);
    const token = "0".repeat(64);
    record.text = JSON.stringify({ ...saved, token });
    const changed = () =>
      new Promise<void>((resolve) => {
        const off = server.onStateChange(() => {
          off();
          resolve();
        });
      });
    try {
      const failed = changed();
      server.start();
      await failed;
      expect(server.state).toMatchObject({
        state: "unavailable",
        message: expect.stringContaining("EACCES"),
      });
      expect(accept).not.toHaveBeenCalled();
      record.text = JSON.stringify(saved);
      first.close();
      const second = await listenWindows(dataDir, system, accept);
      try {
        const ready = changed();
        server.retry("person");
        await ready;
        expect(server.state).toMatchObject({ state: "connected", machine: "local" });
        expect(accept).toHaveBeenCalledOnce();
        const seen = JSON.stringify([server.state, log.mock.calls]);
        for (const secret of [
          token,
          saved.token,
          saved.pipe,
          JSON.parse(records.get(path)!.text).pipe,
        ])
          expect(seen).not.toContain(secret);
      } finally {
        second.close();
      }
    } finally {
      server.close();
      first.close();
    }
  });

  test("cancels a pending proof and discards queued writes without reporting a connection", async () => {
    const { system, listeners } = standIn();
    const listener = await listenWindows(dataDir, system, vi.fn());
    const [name] = listeners.keys();
    const received: Buffer[] = [];
    listeners.set(name, (socket) => socket.on("data", (bytes: Buffer) => received.push(bytes)));
    const event = vi.fn();
    const dial = vi.spyOn(system, "connect");
    const carrier = socketCarrier(
      dataDir,
      undefined,
      system,
    )({ connected: event, data: event, failed: event, closed: event, drained: event });
    carrier.write(Buffer.from("pending"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    carrier.close();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(dial.mock.results[0].value).toMatchObject({ destroyed: true });
    expect(carrier.unsentBytes()).toBe(0);
    expect(Buffer.concat(received)).toHaveLength(32);
    expect(event).not.toHaveBeenCalled();
    listener.close();
  });
});
