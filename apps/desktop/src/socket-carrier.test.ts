import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maxUploadUnsentBytes } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { dataDirFromArgs, displayPath, socketPathFor } from "./data-dir";
import type { Carrier, CarrierEvents } from "./server-connection";
import { maxSocketPathBytes, socketCarrier } from "./socket-carrier";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "ws-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** Opens a carrier and resolves with the first thing it reports. */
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
    const carrier = socketCarrier(path)(events);
  });
}

describe("the socket carrier", () => {
  test("reports a missing socket as ENOENT", async () => {
    expect(await outcome(join(folder, "server.sock"))).toMatchObject({
      kind: "failed",
      code: "ENOENT",
    });
  });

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
        carrier = socketCarrier(path)({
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

  test("connects, passes bytes both ways and reports the end", async () => {
    const path = join(folder, "server.sock");
    const server = createServer((socket) => {
      socket.once("data", (chunk) => socket.end(chunk));
    });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    try {
      const received: number[] = [];
      await new Promise<void>((resolve) => {
        const carrier = socketCarrier(path)({
          connected: () => carrier.write(new Uint8Array([1, 2, 3])),
          failed: () => {},
          data: (bytes) => received.push(...bytes),
          closed: resolve,
        });
      });
      expect(received).toEqual([1, 2, 3]);
    } finally {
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
