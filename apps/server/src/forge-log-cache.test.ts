import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { LogCache, logLimits } from "./forge-log-cache.ts";
import { logRange, logSearch } from "./forge-log-lines.ts";
import { job, path } from "./forge-runs-test-support.ts";
import { holdLog, repository, standIn } from "./forge-test-support.ts";
import { dataDir, root, useSessionServers } from "./test-session-server.ts";
import { withTimeout } from "./test-support.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const endpoint = path + "/actions/jobs/23";
const log = endpoint + "/logs";
const metadata = { json: job };
const answer = { status: 200, stdout: "last" };
const login = "tide";
const uid = process.getuid!();
const busy = { code: "forge_busy" };
const failed = { code: "forge_failed" };
let cache: LogCache;
let gh: ReturnType<typeof standIn>;
let folder: string;
beforeEach(() => {
  gh = standIn(root);
  gh.forge.cache.signedInAs(login);
  mkdirSync(dataDir);
  folder = join(dataDir, "cache", "forge-logs");
});
afterEach(() => {
  gh.controller.abort();
  cache?.close();
});
const files = () => readdirSync(folder);
const context = (id = "23") => ({
  forge: gh.forge,
  repo: repository,
  login,
  job: id,
  request: gh.request(),
  refresh: false,
  check: () => {},
});
const read = (fields: Partial<ReturnType<typeof context>> = {}) =>
  cache.use(
    { ...context(), ...fields },
    async (file, index, check) => (await logRange(file, index, 1, 1, check)).lines[0]?.text,
  );
function synthetic(value: string) {
  const downloads: string[] = [];
  vi.spyOn(gh.forge, "downloadLog").mockImplementation(async (repo, id, sink) => {
    if (!sink) return;
    downloads.push(repo.name + "/" + id);
    await sink(Buffer.from(value));
  });
  return downloads;
}

test.each([401, 403, 404])(
  "access is checked after 15 seconds and lost access (%i) removes the file",
  async (status) => {
    cache = new LogCache(dataDir, uid);
    gh.answer({}, { [endpoint]: [metadata, metadata, { status, code: 1 }], [log]: answer });
    expect(await read()).toBe("last");
    gh.clock.advance(14999);
    expect(await read()).toBe("last");
    expect(gh.api()).toHaveLength(2);
    gh.clock.advance(1);
    expect(await read()).toBe("last");
    gh.clock.advance(15000);
    await expect(read()).rejects.toMatchObject({
      code:
        status === 401 ? "forge_signed_out" : status === 403 ? "forge_no_permission" : "not_found",
    });
    expect(gh.api().map((c) => c.args[1])).toEqual([endpoint, log, endpoint, endpoint]);
    expect(files()).toEqual([]);
  },
);

test("repository invalidation is selective and sign-out or changing login drops all files", async () => {
  cache = new LogCache(dataDir, uid);
  const downloads = synthetic("one");
  const other = { ...repository, name: "another" };
  await read();
  await read({ repo: other });
  await read({ repo: { ...repository, owner: "ACME" } });
  expect(files()).toHaveLength(2);
  gh.forge.cache.invalidate(repository);
  expect(files()).toHaveLength(1);
  await read({ repo: other });
  await read();
  expect(downloads).toEqual(["widget/23", "another/23", "widget/23"]);
  gh.forge.cache.signedInAs("new");
  expect(files()).toEqual([]);
  await expect(read()).rejects.toMatchObject(failed);
  await read({ login: "new" });
  expect(downloads).toHaveLength(4);
  gh.forge.cache.signedInAs();
  expect(files()).toEqual([]);
});

test.each(["write", "login"])("a late download cannot republish after a %s", async (reason) => {
  cache = new LogCache(dataDir, uid);
  const ready = holdLog();
  const release = holdLog();
  const provider = vi
    .spyOn(gh.forge, "downloadLog")
    .mockImplementationOnce(async (_repo, _id, sink) => {
      await sink!(Buffer.from("late"));
      ready.resolve();
      await release.promise;
    });
  const pending = read();
  await withTimeout(ready.promise, 10000, "partial download");
  if (reason === "login") gh.forge.cache.signedInAs("new");
  else gh.forge.cache.invalidate(repository);
  release.resolve();
  await expect(pending).rejects.toMatchObject(failed);
  expect(files()).toEqual([]);
  gh.forge.cache.signedInAs(login);
  gh.answer({}, { [endpoint]: metadata, [log]: answer });
  expect(await read()).toBe("last");
  expect(provider).toHaveBeenCalledTimes(2);
});

test("byte reservations evict the least recent idle file and never replace one being read", async () => {
  expect(logLimits).toEqual({ bytes: 512 * 1024 * 1024, capacity: 64 * 1024 * 1024, jobs: 200 });
  cache = new LogCache(dataDir, uid, { ...logLimits, bytes: 8, capacity: 4 });
  const downloads = synthetic("word");
  const get = (job: string) => read({ job });
  await get("1");
  await get("2");
  await get("1");
  expect(files()).toHaveLength(2);
  await get("3");
  await get("1");
  await get("2");
  expect(downloads).toEqual(["widget/1", "widget/2", "widget/3", "widget/2"]);
  const wait = holdLog();
  const ready = holdLog();
  let calls = 0;
  const reads = ["1", "2"].map((id) =>
    cache.use(context(id), async () => {
      if (++calls === 2) ready.resolve();
      await wait.promise;
    }),
  );
  await withTimeout(ready.promise, 10000, "busy files");
  try {
    await expect(get("3")).rejects.toMatchObject(busy);
    expect(files()).toHaveLength(2);
  } finally {
    wait.resolve();
    await Promise.all(reads);
  }
  expect(await get("3")).toBe("word");
});

test("200 empty logs fit, and the 201st evicts one", async () => {
  cache = new LogCache(dataDir, uid);
  const downloads = synthetic("");
  for (let n = 1; n <= 200; n++) await read({ job: String(n) });
  expect(files()).toHaveLength(200);
  await read({ job: "201" });
  expect(files()).toHaveLength(200);
  await read({ job: "2" });
  await read({ job: "1" });
  expect(downloads).toHaveLength(202);
});

test("partial files count towards both limits, and the last cancelled reader frees the reservation", async () => {
  cache = new LogCache(dataDir, uid, { jobs: 2, bytes: 4, capacity: 4 });
  const ready = holdLog();
  const provider = vi
    .spyOn(gh.forge, "downloadLog")
    .mockImplementation(async (_repo, id, sink, request) => {
      await sink!(Buffer.from("four"));
      if (id === "23") {
        ready.resolve();
        await new Promise<void>((_, reject) =>
          request.signal.addEventListener("abort", () => reject(request.signal.reason), {
            once: true,
          }),
        );
      }
    });
  const first = new AbortController();
  const second = new AbortController();
  const one = read({ request: gh.request(first.signal) });
  const two = read({ request: gh.request(second.signal) });
  await withTimeout(ready.promise, 10000, "first write");
  first.abort(new Error("first"));
  await expect(one).rejects.toThrow("first");
  expect(files()).toHaveLength(1);
  expect(provider).toHaveBeenCalledTimes(1);
  await expect(read({ job: "4" })).rejects.toMatchObject(busy);
  second.abort(new Error("second"));
  await expect(two).rejects.toThrow("second");
  expect(files()).toEqual([]);
  expect(await read({ job: "4" })).toBe("four");
});

test("four active reads and 32 queued share local slots and an abort releases a queued place", async () => {
  cache = new LogCache(dataDir, uid);
  synthetic("line");
  await read();
  const gate = holdLog();
  let active = 0;
  const start = () =>
    cache.use(context(), async () => {
      active++;
      await gate.promise;
      active--;
    });
  const running = Array.from({ length: 4 }, start);
  await vi.waitFor(() => expect(active).toBe(4));
  const queued = Array.from({ length: 31 }, start);
  const controller = new AbortController();
  const extra = read({ request: gh.request(controller.signal) });
  await expect(read()).rejects.toMatchObject(busy);
  expect(active).toBe(4);
  controller.abort(new Error("gone"));
  await expect(extra).rejects.toThrow("gone");
  const last = read();
  gate.resolve();
  await Promise.all([...running, ...queued]);
  expect(await last).toBe("line");
});

test.each(["cache", "forge-logs", "file"])(
  "a link replacing %s cannot expose or delete anything outside",
  async (part) => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    const marker = join(outside, "marker");
    writeFileSync(marker, "safe");
    const parent = join(dataDir, "cache");
    if (part === "cache") symlinkSync(outside, parent);
    if (part === "forge-logs") {
      mkdirSync(parent);
      symlinkSync(outside, folder);
    }
    cache = new LogCache(dataDir, uid);
    synthetic("data");
    if (part === "file") {
      await read();
      const name = join(folder, files()[0]!);
      unlinkSync(name);
      symlinkSync(marker, name);
    }
    await expect(read()).rejects.toMatchObject(failed);
    expect(readFileSync(marker, "utf8")).toBe("safe");
    expect(readdirSync(outside)).toEqual(["marker"]);
  },
);

test("a simulated disk failure gives a fixed refusal and discards the partial log", async () => {
  cache = new LogCache(dataDir, uid);
  vi.spyOn(gh.forge, "downloadLog").mockImplementation(async (_repo, _id, sink) => {
    await sink!(Buffer.from("first"));
    throw Object.assign(new Error("private file and content"), { code: "ENOSPC" });
  });
  await expect(read()).rejects.toMatchObject({
    ...failed,
    message: "The server could not store or read the job log.",
  });
  expect(files()).toEqual([]);
});

test("a cache hit cannot serve a truncated file and a new download repairs the entry", async () => {
  cache = new LogCache(dataDir, uid);
  const downloads = synthetic("word");
  await read();
  writeFileSync(join(folder, files()[0]!), "");
  await expect(read()).rejects.toMatchObject(failed);
  expect(files()).toEqual([]);
  expect(await read()).toBe("word");
  expect(downloads).toHaveLength(2);
});

test("a search joining a download after 15 seconds rechecks job access", async () => {
  cache = new LogCache(dataDir, uid);
  gh.answer(
    {},
    { [endpoint]: [metadata, { status: 403, code: 1 }], [log]: { ...answer, wait: "file" } },
  );
  const first = read().catch((error: unknown) => error);
  await gh.waitFor(2);
  gh.clock.advance(15000);
  const search = cache.use(context(), (file, index, check) =>
    logSearch(file, index, "last", check, gh.clock),
  );
  gh.release();
  await Promise.all([first, expect(search).rejects.toMatchObject({ code: "forge_no_permission" })]);
  expect(gh.api().map((call) => call.args[1])).toEqual([endpoint, log, endpoint]);
  expect(files()).toEqual([]);
});

async function heldAccess() {
  cache = new LogCache(dataDir, uid);
  gh.answer({}, { [endpoint]: [metadata, { ...metadata, wait: "file" }], [log]: answer });
  await read();
  gh.clock.advance(15000);
  return vi.spyOn(gh.forge, "downloadLog");
}

test.each([0, 1])(
  "cancelling reader %i leaves the shared access check to the other reader",
  async (cancelled) => {
    const access = await heldAccess();
    const controllers = [new AbortController(), new AbortController()];
    const start = (i: number) =>
      read({ request: gh.request(controllers[i]!.signal) }).catch((error: unknown) => error);
    const readers = [start(0)];
    await gh.waitFor(3);
    readers.push(start(1));
    await vi.waitFor(() => expect(access).toHaveBeenCalledTimes(2));
    const reason = new Error("reader left");
    controllers[cancelled]!.abort(reason);
    try {
      expect(await withTimeout(readers[cancelled]!, 2000, "cancelled reader")).toBe(reason);
    } finally {
      gh.release();
      await Promise.all(readers);
    }
    expect(await readers[1 - cancelled]).toBe("last");
    expect(gh.api()).toHaveLength(3);
  },
);

test("a reader joining a metadata check has its own 30-second deadline", async () => {
  const access = await heldAccess();
  const first = read();
  await gh.waitFor(3);
  const second = read({ request: { ...gh.request(), startedAt: gh.clock.now() - 29999 } }).catch(
    (error: unknown) => error,
  );
  await vi.waitFor(() => expect(access).toHaveBeenCalledTimes(2));
  gh.clock.advance(1);
  try {
    expect(await withTimeout(second, 2000, "metadata timeout")).toMatchObject({
      code: "timed_out",
    });
  } finally {
    gh.release();
    await Promise.all([first, second]);
  }
  expect(await first).toBe("last");
});

test("a rate limit refuses queued local readers before a slot becomes free", async () => {
  cache = new LogCache(dataDir, uid);
  gh.answer(
    {},
    { [endpoint]: metadata, [log]: answer, user: { status: 429, headers: { "Retry-After": "1" } } },
  );
  await read();
  const gate = holdLog();
  let active = 0;
  const running = Array.from({ length: 4 }, () =>
    cache.use(context(), async () => {
      active++;
      await gate.promise;
    }),
  );
  await vi.waitFor(() => expect(active).toBe(4));
  const queued = read().catch((error: unknown) => error);
  try {
    await expect(gh.forge.account(gh.request(), true)).rejects.toMatchObject({
      code: "forge_rate_limited",
    });
    gh.clock.advance(1000);
    expect(await withTimeout(queued, 2000, "queued reader")).toMatchObject({
      code: "forge_rate_limited",
    });
  } finally {
    gate.resolve();
    await Promise.all([...running, queued]);
  }
});

test("refresh starts a new download while the previous one is in progress", async () => {
  cache = new LogCache(dataDir, uid);
  gh.answer(
    {},
    {
      [endpoint]: metadata,
      [log]: [
        { ...answer, wait: "file" },
        { status: 200, stdout: "new" },
      ],
    },
  );
  const first = read();
  await gh.waitFor(2);
  const fresh = read({ refresh: true });
  gh.release();
  expect(await first).toBe("last");
  expect(await fresh).toBe("new");
  expect(await read()).toBe("new");
  expect(gh.api().filter((call) => call.args[1] === log)).toHaveLength(2);
  expect(files()).toHaveLength(1);
});

test.each(["replacement", "hard link"])(
  "a same-size %s cannot supply a cached log",
  async (kind) => {
    cache = new LogCache(dataDir, uid);
    synthetic("data");
    await read();
    const file = join(folder, files()[0]!);
    const other = join(root, "other");
    if (kind === "replacement") {
      writeFileSync(other, "fake");
      renameSync(other, file);
    } else linkSync(file, other);
    await expect(read()).rejects.toMatchObject(failed);
  },
);

test("sign-out during the first metadata check keeps its refusal and drops the file", async () => {
  cache = new LogCache(dataDir, uid);
  gh.answer({ status: 401, code: 1 });
  await expect(read()).rejects.toMatchObject({ code: "forge_signed_out" });
  expect(files()).toEqual([]);
  expect(gh.forge.cache.login).toBeUndefined();
});
