import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { CustomLimits } from "./custom-limits.ts";

const window = { id: "week", label: "Weekly", percentUsed: 34.5, resetsAt: null };
const account = { id: "eng", label: "Engineering", windows: [window] };
const answer = {
  accounts: [
    { ...account, windows: [window, { ...window, id: "day", resetsAt: 1800230400000 }] },
    { ...account, id: "ops", label: "Operations" },
  ],
};
const address = "https://limits.example.org/current";
const folders: string[] = [];

function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function folder() {
  const path = mkdtempSync(join(tmpdir(), "limits-"));
  folders.push(path);
  return path;
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("checks the exact URL before saving, keeps keys local and refuses redirects", async () => {
  const seen: unknown[] = [];
  let offline = false;
  const server = createServer((req, res) => {
    seen.push([req.method, req.url, req.headers.authorization, req.headers.cookie]);
    if (offline) res.writeHead(503);
    if (req.url === "/redirect") res.writeHead(302, { location: "/elsewhere" });
    res.end(JSON.stringify(req.url === "/bad" ? [] : answer));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const listener = server.address();
    if (!listener || typeof listener === "string") throw new Error("No HTTP port");
    const host = "127.0.0.1:" + listener.port;
    const base = "http://" + host;
    const url = base + "/one";
    const path = folder();
    const limits = new CustomLimits(path);
    await expect(limits.set({ address: base + "/bad" })).rejects.toThrow(
      /object containing accounts/,
    );
    expect(limits.state().address).toBeNull();
    await limits.set({ address: url, key: "sample-secret" });
    expect(limits.state()).toEqual({ name: host, address: url, keySet: true, enabled: true });
    expect(statSync(join(path, "custom-limits/source.json")).mode & 0o777).toBe(0o600);
    const first = (await limits.read()).source;
    expect(first?.accounts).toEqual(answer.accounts);
    offline = true;
    expect((await limits.read(true)).source).toMatchObject({
      state: "failed",
      accounts: answer.accounts,
      readAt: first?.readAt,
    });
    offline = false;
    expect((await limits.read(true)).source?.state).toBe("ok");
    await expect(limits.set({ address: base + "/redirect", key: "other" })).rejects.toThrow(
      /redirect/,
    );
    expect(limits.state().address).toBe(url);
    const restarted = new CustomLimits(path);
    await restarted.set({ address: url, name: "My team" });
    await restarted.set({ address: base + "/two" });
    await restarted.set({ address: url, key: "new-key" });
    await restarted.set({ address: url, key: null });
    restarted.enable(false, true);
    expect(await restarted.read(true)).toEqual({ source: null });
    expect(seen).toEqual([
      ["GET", "/bad", undefined, undefined],
      ["GET", "/one", "Bearer sample-secret", undefined],
      ["GET", "/one", "Bearer sample-secret", undefined],
      ["GET", "/one", "Bearer sample-secret", undefined],
      ["GET", "/redirect", "Bearer other", undefined],
      ["GET", "/one", "Bearer sample-secret", undefined],
      ["GET", "/two", undefined, undefined],
      ["GET", "/one", "Bearer new-key", undefined],
      ["GET", "/one", undefined, undefined],
    ]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a failed edit keeps both accounts, outages keep their time and retries clear the warning", async () => {
  const get = vi.fn().mockImplementation(async () => Response.json(answer));
  vi.stubGlobal("fetch", get);
  const limits = new CustomLimits(folder());
  await limits.set({ address, key: "secret-key" });
  const first = await limits.read();
  expect(first.source?.accounts).toEqual(answer.accounts);
  expect(get).toHaveBeenCalledTimes(1);
  get.mockResolvedValueOnce(Response.json([]));
  await expect(limits.set({ address, name: "Wrong" })).rejects.toThrow(
    /object containing accounts/,
  );
  expect(await limits.read()).toEqual(first);
  get.mockResolvedValueOnce(new Response("private", { status: 503 }));
  const [a, b] = await Promise.all([limits.read(true), limits.read(true)]);
  expect(get).toHaveBeenCalledTimes(3);
  expect(a).toEqual(b);
  expect(a.source).toMatchObject({
    state: "failed",
    accounts: answer.accounts,
    readAt: first.source?.readAt,
    message: "The address returned HTTP 503.",
  });
  expect((await limits.read(true)).source).toMatchObject({ state: "ok", message: null });
  limits.enable(false);
  expect(await limits.read(true)).toEqual({ source: null });
  expect(limits.state().keySet).toBe(true);
  limits.enable(true);
  const pending = pendingResponse();
  get.mockReturnValueOnce(pending.promise);
  const old = limits.read(true);
  limits.enable(false, true);
  pending.resolve(Response.json(answer));
  expect(await old).toEqual({ source: null });
  expect(await limits.read(true)).toEqual({ source: null });
  expect(limits.state()).toEqual({
    address,
    name: "limits.example.org",
    enabled: false,
    keySet: false,
  });
  expect(get).toHaveBeenCalledTimes(5);
});

test("rejects the whole answer with a safe field name and limits the response bytes", async () => {
  const limits = new CustomLimits(folder());
  for (const [data, reason] of [
    [{ accounts: [] }, /accounts/],
    [{ accounts: [account, account] }, /account id/],
    [{ accounts: Array(17).fill(account) }, /accounts/],
    [{ accounts: [{ ...account, windows: [window, window] }] }, /window id/],
    [{ accounts: [{ ...account, windows: [] }] }, /windows/],
    [{ accounts: [{ ...account, label: "  " }] }, /label/],
    [{ accounts: [{ ...account, id: "bad\n" }] }, /id/],
    ...[100.1, -1, 3.45, "private", null].map(
      (percentUsed) =>
        [
          { accounts: [{ ...account, windows: [{ ...window, percentUsed }] }] },
          /percentUsed/,
        ] as const,
    ),
  ] as const) {
    vi.stubGlobal("fetch", async () => Response.json(data));
    await expect(limits.set({ address })).rejects.toThrow(reason);
  }
  vi.stubGlobal("fetch", async () => new Response("x".repeat(256 * 1024 + 1)));
  await expect(limits.set({ address })).rejects.toThrow(/256 KiB/);
  expect(limits.state().enabled).toBe(false);
});

test("the key survives a restart and a failed edit but never follows a change of path", async () => {
  const get = vi.fn().mockImplementation(async () => Response.json(answer));
  vi.stubGlobal("fetch", get);
  const path = folder();
  const original = new CustomLimits(path);
  await original.set({ address, key: "sample-key" });
  const limits = new CustomLimits(path);
  get.mockResolvedValueOnce(new Response(null, { status: 302 }));
  await expect(limits.set({ address, key: "replacement" })).rejects.toThrow(/redirect/);
  await limits.set({ address });
  expect(get).toHaveBeenLastCalledWith(
    address,
    expect.objectContaining({
      credentials: "omit",
      redirect: "manual",
      headers: { Authorization: "Bearer sample-key" },
    }),
  );
  await limits.set({ address: address + "/other" });
  expect(get).toHaveBeenLastCalledWith(
    address + "/other",
    expect.objectContaining({ headers: {} }),
  );
  expect(new CustomLimits(path).state().keySet).toBe(false);
  await limits.set({ address, key: "replacement" });
  await limits.set({ address, key: null });
  expect(get).toHaveBeenLastCalledWith(address, expect.objectContaining({ headers: {} }));
  limits.enable(false, true);
  expect(await new CustomLimits(path).read(true)).toEqual({ source: null });
  expect(get).toHaveBeenCalledTimes(6);
});

test("a new source replaces an in-flight reading and a first outage has no figures", async () => {
  const get = vi.fn().mockImplementation(async () => Response.json(answer));
  vi.stubGlobal("fetch", get);
  const path = folder();
  await new CustomLimits(path).set({ address });
  const limits = new CustomLimits(path);
  get.mockRejectedValueOnce(new Error("private"));
  expect((await limits.read()).source).toMatchObject({
    accounts: [],
    state: "failed",
    readAt: null,
    message: "Cannot reach the address.",
  });
  const late = pendingResponse();
  get.mockReturnValueOnce(late.promise);
  const old = limits.read(true);
  await limits.set({ address: address + "/new", name: "New" });
  late.resolve(Response.json({ accounts: [account] }));
  await old;
  expect((await limits.read()).source).toMatchObject({ name: "New", accounts: answer.accounts });
});

test("ordinary reads share the check for five minutes and refresh at a window reset", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  try {
    const get = vi.fn().mockImplementation(async () => Response.json(answer));
    const windows = [{ ...window, resetsAt: 2000 }];
    get.mockResolvedValueOnce(Response.json({ accounts: [{ ...account, windows }] }));
    vi.stubGlobal("fetch", get);
    const limits = new CustomLimits(folder());
    await limits.set({ address });
    await limits.read();
    expect(get).toHaveBeenCalledTimes(1);
    now.mockReturnValue(2000);
    await limits.read();
    expect(get).toHaveBeenCalledTimes(2);
    now.mockReturnValue(301999);
    await limits.read();
    expect(get).toHaveBeenCalledTimes(2);
    now.mockReturnValue(302000);
    await limits.read();
    expect(get).toHaveBeenCalledTimes(3);
  } finally {
    now.mockRestore();
  }
});

test("a reflected credential and a file readable by others never reach a client", async () => {
  const path = folder();
  const key = "sample-secret";
  const limits = new CustomLimits(path);
  const get = vi.fn().mockImplementation(async () => Response.json(answer));
  vi.stubGlobal("fetch", get);
  await limits.set({ address, key });
  const label = "Bearer " + key;
  get.mockResolvedValueOnce(Response.json({ accounts: [{ ...account, label }] }));
  const failed = await limits.read(true);
  expect(failed.source?.state).toBe("failed");
  expect(JSON.stringify(failed)).not.toContain(key);
  expect(JSON.stringify(limits.state())).not.toContain(key);
  const file = join(path, "custom-limits/source.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  chmodSync(file, 0o644);
  await expect(new CustomLimits(path).read()).rejects.toThrow(/private custom limits file/);
  expect(get).toHaveBeenCalledTimes(2);
});
