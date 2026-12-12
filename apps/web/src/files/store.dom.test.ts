import { expect, test, vi } from "vite-plus/test";
import { ok, type Outcome } from "../sessions/project-actions";
import { deferred, page } from "../test/files";
import { createMockFilesSource } from "./mock-source";
import type { FilesReadResult } from "./source";
import { FilesStore, Transfers } from "./store";

test("a burst of file opens releases superseded requests while the first read is still held", async () => {
  const held = deferred<Outcome<FilesReadResult>>();
  const source = createMockFilesSource({ a: { text: "a" }, b: { text: "b" } });
  const started = deferred<void>();
  const read = vi.spyOn(source, "read").mockImplementationOnce(() => {
    started.resolve();
    return held.promise;
  });
  const transfers = new Transfers();
  const requests = vi.spyOn(transfers.reads, "run");
  const store = new FilesStore(source, "s1", transfers);
  const detach = store.attach();
  try {
    store.open("a");
    await started.promise;
    expect(read).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 1000; i++) store.open(i % 2 ? "a" : "b");
    store.open("b");
    await Promise.all(requests.mock.results.slice(1, -1).map((result) => result.value));
    expect(read).toHaveBeenCalledTimes(1);
    held.resolve(ok(page("old")));
    await requests.mock.results.at(-1)!.value;
    expect(read.mock.calls.map((c) => c[1])).toEqual(["a", "b"]);
    expect(store.file?.visibleLine(1)).toBe("b");
  } finally {
    detach();
  }
});
