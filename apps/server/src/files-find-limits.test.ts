import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { listingKeptMs, maxHeldListings } from "./files-find.ts";
import { maxRunningFileCalls, maxWaitingFileCalls } from "./files-methods.ts";
import type { FilesSystem, FolderEntryName } from "./files-system.ts";
import { expectNoneOf, failure, useHarness, type Harness } from "./files-test-support.ts";
import { initRepository, pathWith, writeGitWrapper } from "./git-test-support.ts";
import { withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

const heldPidFiles: string[] = [];

afterEach(() => {
  for (const file of heldPidFiles.splice(0)) {
    if (!existsSync(file)) continue;
    const pid = Number(readFileSync(file, "utf8"));
    if (!Number.isInteger(pid) || pid <= 1) continue;
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        continue;
      }
    }
  }
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function countingRootOpens(opens: Map<string, number>) {
  return (base: FilesSystem): FilesSystem => ({
    ...base,
    openFolder: (path) => {
      const key = path.toString();
      opens.set(key, (opens.get(key) ?? 0) + 1);
      return base.openFolder(path);
    },
  });
}

function folders(h: Harness, count: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const id = `f${index}`;
    const folder = h.mkdir(id);
    h.write(`${id}/file-${index}.txt`, "x");
    h.folders.set(id, folder);
    return id;
  });
}

describe("the time limit of ten seconds", () => {
  test("times a listing out from its arrival, logs one line and starts nothing after", async () => {
    const calls: string[] = [];
    const gate = deferred();
    const held = deferred();
    const finished = deferred();
    const h = harness({
      clock: "fake",
      system: (base): FilesSystem => ({
        realPath: (path) => {
          calls.push("realPath");
          return base.realPath(path);
        },
        lstat: (path) => {
          calls.push("lstat");
          return base.lstat(path);
        },
        open: (path) => {
          calls.push("open");
          return base.open(path);
        },
        openFolder: async (path) => {
          calls.push("openFolder");
          const folder = await base.openFolder(path);
          return {
            ...folder,
            entries: async function* (): AsyncGenerator<FolderEntryName> {
              try {
                let first = true;
                for await (const entry of folder.entries()) {
                  if (!first) calls.push("entry");
                  yield entry;
                  if (first) {
                    first = false;
                    held.resolve();
                    await gate.promise;
                  }
                }
              } finally {
                finished.resolve();
              }
            },
            close: () => {
              calls.push("close");
              return folder.close();
            },
          };
        },
      }),
    });
    for (const name of ["a.txt", "b.txt", "c.txt"]) h.write(name, "x");
    const outcome = failure(h.rawFind("secret-query"));
    await withTimeout(held.promise, 5000, "the listing to hold its walk");
    h.fakeClock!.advance(10_000);
    expect(await withTimeout(outcome, 5000, "the request to time out")).toEqual({
      code: errorCode.timedOut,
      message: "The folder took longer than 10 seconds to list.",
    });
    const before = [...calls];
    const gitRuns = h.gitRuns.count;
    gate.resolve();
    await withTimeout(finished.promise, 5000, "the held walk to return");
    await vi.waitFor(() => expect(h.files.running).toBe(0), { timeout: 5000 });
    expect(calls).toEqual([...before, "entry", "close"]);
    expect(h.gitRuns.count).toBe(gitRuns);
    expect(h.logs).toEqual(['files.find on project "p" failed with timed_out after 10000 ms']);
    expect(expectNoneOf(h.logs, ["secret-query", h.root])).toEqual([]);
    expect((await withTimeout(h.find(""), 5000, "a fresh request")).paths).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
    ]);
  });

  test("a request that shared a listing whose request timed out makes its own", async () => {
    const opens = new Map<string, number>();
    const gate = deferred();
    const held = deferred();
    let holds = 1;
    const h = harness({
      clock: "fake",
      system: (base): FilesSystem => ({
        ...base,
        openFolder: async (path) => {
          const key = path.toString();
          opens.set(key, (opens.get(key) ?? 0) + 1);
          const folder = await base.openFolder(path);
          if (holds === 0) return folder;
          holds--;
          return {
            ...folder,
            entries: async function* (): AsyncGenerator<FolderEntryName> {
              held.resolve();
              await gate.promise;
              yield* folder.entries();
            },
          };
        },
      }),
    });
    h.write("a.txt", "x");
    const first = failure(h.rawFind(""));
    await withTimeout(held.promise, 5000, "the first listing to be held");
    h.fakeClock!.advance(5000);
    const second = h.find("");
    h.fakeClock!.advance(5000);
    expect((await withTimeout(first, 5000, "the first request to time out")).code).toBe(
      errorCode.timedOut,
    );
    gate.resolve();
    expect(await withTimeout(second, 5000, "the second request")).toEqual({
      paths: ["a.txt"],
      complete: true,
    });
    expect(opens.get(h.project)).toBe(2);
  });

  test("a request that shared a listing whose Git call passed the first request's time makes its own", async () => {
    const files = { once: "", pid: "" };
    const h = harness({
      clock: "fake",
      environment: (base, root) => {
        const bin = join(root, "bin");
        files.once = join(root, "held-once");
        files.pid = join(root, "held.pid");
        heldPidFiles.push(files.pid);
        writeGitWrapper(
          bin,
          base,
          `case "$*" in *ls-files*) if [ ! -e '${files.once}' ]; then : > '${files.once}'; echo $$ > '${files.pid}'; sleep 600 & wait; fi;; esac`,
        );
        return { ...base, PATH: pathWith(base, bin) };
      },
    });
    initRepository(h.env, h.project);
    h.write("a.txt", "x");
    const first = failure(h.rawFind(""));
    await vi.waitFor(() => expect(existsSync(files.pid)).toBe(true), { timeout: 20_000 });
    h.fakeClock!.advance(5000);
    const second = h.find("");
    h.fakeClock!.advance(5000);
    expect((await withTimeout(first, 20_000, "the first request to time out")).code).toBe(
      errorCode.timedOut,
    );
    expect(await withTimeout(second, 20_000, "the second request")).toEqual({
      paths: ["a.txt"],
      complete: true,
    });
  });
});

describe("how many requests run and wait", () => {
  test(`runs ${maxRunningFileCalls} listings at once, lets ${maxWaitingFileCalls} wait, and refuses the next`, async () => {
    const gate = deferred();
    const eight = deferred();
    let entered = 0;
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        openFolder: async (path) => {
          entered++;
          if (entered === 8) eight.resolve();
          await gate.promise;
          return base.openFolder(path);
        },
      }),
    });
    const ids = folders(h, 73);
    const calls = ids.map((id) => h.rawFind("", id));
    const refused = await withTimeout(failure(calls[72]!), 5000, "the 73rd to be refused");
    await withTimeout(eight.promise, 5000, "eight listings to run");
    expect([h.files.running, h.files.waiting, entered]).toEqual([8, 64, 8]);
    expect(refused).toEqual({
      code: errorCode.filesBusy,
      message: "The server is reading too many files at once. Try again in a moment.",
    });
    gate.resolve();
    const finished = await withTimeout(
      Promise.allSettled(calls.slice(0, 72)),
      60_000,
      "the running and waiting requests to finish",
    );
    expect(finished.every((outcome) => outcome.status === "fulfilled")).toBe(true);
    expect([h.files.running, h.files.waiting]).toEqual([0, 0]);
    expect(h.files.heldListings).toBe(maxHeldListings);
  });
});

describe("kept listings", () => {
  test("twenty requests for one folder within ten seconds share one listing", async () => {
    const opens = new Map<string, number>();
    const h = harness({ clock: "fake", system: countingRootOpens(opens) });
    h.write("README.md", "r");
    h.write("docs/readme-old/notes.txt", "n");
    const queries = ["r", "rd", "rdm", "rdme"];
    for (let index = 0; index < 20; index++) {
      const found = await withTimeout(h.find(queries[index % 4]!), 5000, "a request");
      expect(found.paths[0]).toBe("README.md");
      h.fakeClock!.advance(450);
    }
    expect(opens.get(h.project)).toBe(1);
  });

  test("lists the folder again once its listing was kept for ten seconds", async () => {
    const opens = new Map<string, number>();
    const h = harness({ clock: "fake", system: countingRootOpens(opens) });
    h.write("a.txt", "a");
    await h.find("");
    h.fakeClock!.advance(listingKeptMs - 1);
    await h.find("");
    expect(opens.get(h.project)).toBe(1);
    h.fakeClock!.advance(1);
    h.write("b.txt", "b");
    expect((await h.find("")).paths).toEqual(["a.txt", "b.txt"]);
    expect(opens.get(h.project)).toBe(2);
    expect(listingKeptMs).toBe(10_000);
  });

  test("holds at most 8 listings, and lets go of the oldest kept one first", async () => {
    const opens = new Map<string, number>();
    const h = harness({ clock: "fake", system: countingRootOpens(opens) });
    const ids = folders(h, 9);
    for (const id of ids) await h.find("", id);
    expect(h.files.heldListings).toBe(8);
    await h.find("", "f8");
    await h.find("", "f1");
    expect([opens.get(h.folders.get("f8")!), opens.get(h.folders.get("f1")!)]).toEqual([1, 1]);
    await h.find("", "f0");
    expect(opens.get(h.folders.get("f0")!)).toBe(2);
    expect(h.files.heldListings).toBe(8);
    expect(maxHeldListings).toBe(8);
  });
});
