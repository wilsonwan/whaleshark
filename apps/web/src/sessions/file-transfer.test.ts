import { mediaPageBytes } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { connectedState } from "../test/server";
import type { SessionSource } from "./data";
import { computer, transfer } from "./file-transfer";
import { ok } from "./project-actions";

const size = 200 * 1024 * 1024;
const file = {
  source: { session: "local/s", path: "lake.bin" },
  name: "lake.bin",
  version: "first",
};

function browser() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const click = vi.fn();
  const abort = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  let written = 0;
  const writer = {
    abort,
    close,
    async write(part: Uint8Array) {
      written += part.length;
    },
  };
  const stored = { createWritable: async () => writer, getFile: async () => new Blob() };
  const folder = { getFileHandle: async () => stored, removeEntry: vi.fn(async () => {}) };
  vi.stubGlobal("navigator", { storage: { getDirectory: async () => folder } });
  vi.stubGlobal("document", { createElement: () => ({ click }) });
  let connection = 1;
  const getConnection: SessionSource["getConnection"] = () => ({
    source: "server",
    machine: "Lake",
    state: connectedState(connection, undefined, ["media"]),
    live: true,
    tooOld: false,
  });
  const owner = computer(getConnection())!;
  const bytes = new Uint8Array(mediaPageBytes);
  const readMedia = vi.fn<SessionSource["readMedia"]>(async () =>
    ok({ size, version: "first", bytes }),
  );
  const start = (signal: AbortSignal, progress: (done: number, total: number) => void) =>
    transfer({ getConnection, readMedia }, owner, file, "save", signal, progress);
  return {
    start,
    readMedia,
    abort,
    close,
    click,
    folder,
    written: () => written,
    reconnect: () => connection++,
  };
}

test("stopping a 200 MiB download halfway discards the partial file, then retry starts at zero", async () => {
  const { start, readMedia, abort, close, click, folder, written } = browser();
  const stop = new AbortController();
  expect(
    await start(stop.signal, (done, total) => {
      if (done === total / 2) stop.abort();
    }),
  ).toBe("stopped");
  expect(written()).toBe(size / 2);
  expect(abort).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
  expect(folder.removeEntry).toHaveBeenCalledOnce();
  readMedia.mockClear();
  expect(await start(new AbortController().signal, () => {})).toBe("done");
  expect(close).toHaveBeenCalledOnce();
  expect(click).toHaveBeenCalledOnce();
  expect(readMedia).toHaveBeenCalledTimes(size / mediaPageBytes);
  expect(
    readMedia.mock.calls.every(
      ([from, part], i) =>
        from === file.source &&
        part.length === mediaPageBytes &&
        part.offset === i * mediaPageBytes &&
        part.version === "first",
    ),
  ).toBe(true);
  vi.runAllTimers();
  expect(folder.removeEntry).toHaveBeenCalledTimes(2);
});

test("a reconnect, changed version or short page cannot publish the download", async () => {
  const { start, click, reconnect, readMedia } = browser();
  const signal = new AbortController().signal;
  readMedia.mockResolvedValueOnce(ok({ version: "second", size, bytes: new Uint8Array(1) }));
  expect(await start(signal, () => {})).toBe("changed");
  readMedia.mockResolvedValueOnce(ok({ version: "first", size, bytes: new Uint8Array(1) }));
  expect(await start(signal, () => {})).toBe("read");
  expect(await start(signal, reconnect)).toBe("lost");
  expect(readMedia).toHaveBeenCalledTimes(3);
  expect(click).not.toHaveBeenCalled();
});
