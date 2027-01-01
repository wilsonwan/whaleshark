import { expect, test, vi, onTestFinished } from "vite-plus/test";
import { safeFilename } from "./file-transfers";
import { insideFolder, linuxShare, originalFile } from "./original-file";
import { linuxFormats, windowsDrop, publishFile } from "./file-clipboard";
import { markPaste, reclaimPastes } from "./paste-copies";
import { serverChannels } from "./server-channels";
import { installMedia } from "./media";
import type { BrowserWindow, IpcMain } from "electron";
import type { MachineServers } from "./ssh/machines";
import { link, lstat, mkdtemp, readFile, rm, writeFile, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { mediaPageBytes } from "@whaleshark/protocol";
const choose = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
const userData = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, link: vi.fn(fs.link), lstat: vi.fn(fs.lstat) };
});
vi.mock("electron", () => ({
  app: { getPath: userData },
  dialog: { showSaveDialog: choose, showMessageBox: replace },
}));
vi.mock("./file-clipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./file-clipboard")>()),
  publishFile: vi.fn(async () => {}),
}));

test("only the app can open a stream, tied to its computer, connection and version until closed", async () => {
  const handle = vi.fn();
  const register = vi.fn();
  const page = { mainFrame: {}, on: vi.fn(), session: { protocol: { handle: register } } };
  const window = { webContents: page, isDestroyed: () => false };
  const request = vi.fn(async () => ({
    outcome: "result",
    result: { version: "v", size: 5, data: "YWI=" },
  }));
  installMedia(
    { handle } as unknown as IpcMain,
    window as unknown as BrowserWindow,
    { request } as unknown as MachineServers,
  );
  const invoke = handle.mock.calls[0][1] as (...args: unknown[]) => Promise<string>;
  const serve = register.mock.calls[0][1] as (request: Request) => Response;
  const own = { sender: page, senderFrame: page.mainFrame };
  const source = { session: "s", path: "sample.wav" };
  const info = { source, version: "v", name: "sample.wav", size: 5 };
  expect(await invoke({ ...own, senderFrame: {} }, "open", info, "remote", 3)).toBeUndefined();
  const url = await invoke(own, "open", info, "remote", 3);
  const req = new Request(url, { headers: { Range: "bytes=3-" } });
  expect(await serve(req).text()).toBe("ab");
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "media.read",
    { source, version: "v", offset: 3, length: 2 },
    undefined,
    "remote",
    3,
  );
  await invoke(own, "close", url);
  expect(serve(req).status).toBe(404);
});

test("saving an unsupported remote video writes bounded parts in order to the chosen file", async () => {
  const folder = await mkdtemp(join(process.cwd(), ".media-save-"));
  try {
    const path = join(folder, "film.avi");
    choose.mockResolvedValueOnce({ filePath: path, canceled: false });
    const original = Buffer.alloc(mediaPageBytes * 2 + 7);
    for (let i = 0; i < original.length; i++) original[i] = i % 251;
    const handle = vi.fn();
    const page = { mainFrame: {}, on: vi.fn(), session: { protocol: { handle: vi.fn() } } };
    const own = { sender: page, senderFrame: page.mainFrame };
    const request = vi.fn(
      async (_method: string, { offset, length }: { offset: number; length: number }) => ({
        outcome: "result",
        result: {
          version: "v",
          size: original.length,
          data: original.subarray(offset, offset + length).toString("base64"),
        },
      }),
    );
    installMedia(
      { handle } as unknown as IpcMain,
      { webContents: page, isDestroyed: () => false } as unknown as BrowserWindow,
      { request } as unknown as MachineServers,
    );
    const invoke = handle.mock.calls[0][1] as (...args: unknown[]) => Promise<unknown>;
    const url = await invoke(
      own,
      "open",
      { name: "film.avi", version: "v", size: original.length, source: { attachment: "a" } },
      "remote",
      2,
    );
    expect(await invoke(own, "save", url)).toBe(true);
    expect(request.mock.calls.map(([, part]) => [part.offset, part.length])).toEqual([
      [0, mediaPageBytes],
      [mediaPageBytes, mediaPageBytes],
      [2 * mediaPageBytes, 7],
    ]);
    expect((await readFile(path)).equals(original)).toBe(true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

const remote = "123456789abc";
const token = "12345678-aaaa-bbbb-cccc-111111111111";
const upload = { name: "archive.zip", source: { attachment: "sent" } };

async function transfers(bytes: Buffer, previous?: string) {
  const root = previous ?? (await mkdtemp(join(process.cwd(), ".media-file-")));
  if (!previous) onTestFinished(() => rm(root, { recursive: true, force: true }));
  userData.mockReturnValue(root);
  const target = join(root, upload.name);
  const handle = vi.fn();
  const page = {
    mainFrame: {},
    on: vi.fn(),
    send: vi.fn(),
    session: { protocol: { handle: vi.fn() } },
  };
  const own = { sender: page, senderFrame: page.mainFrame };
  const state = { state: "connected", machine: remote, connection: 3, features: ["media"] };
  const request = vi.fn(
    async (_method: string, part: { offset: number; length: number; version?: string }) => ({
      outcome: "result",
      machine: remote,
      connection: 3,
      result: {
        version: "a",
        size: bytes.length,
        data: bytes.subarray(part.offset, part.offset + part.length).toString("base64"),
      },
    }),
  );
  installMedia(
    { handle } as unknown as IpcMain,
    { webContents: page, isDestroyed: () => false } as unknown as BrowserWindow,
    { request, getState: () => state } as unknown as MachineServers,
  );
  const invoke = handle.mock.calls.find(([name]) => name === serverChannels.fileAction)![1] as (
    ...args: unknown[]
  ) => Promise<unknown>;
  const run = (action: string, input: unknown = upload, event: unknown = own) =>
    invoke(event, action, token, input, remote, 3);
  return { run, root, target, page, state, request, own };
}

test("the file bridge accepts only its own page and rejects paths outside a session", async () => {
  const { run, request, own } = await transfers(Buffer.alloc(0));
  expect(await run("save", upload, { ...own, senderFrame: {} })).toBeUndefined();
  expect(await run("save", { name: "x", source: { session: "s", path: "../x" } })).toBeUndefined();
  expect(await run("editor", { name: "x", source: { session: "s", path: "x" } })).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

test("save pins the file version, reports progress and publishes complete binary files", async () => {
  const bytes = Buffer.alloc(mediaPageBytes * 2 + 17);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const { target, request, page, run } = await transfers(bytes);
  choose.mockResolvedValueOnce({ filePath: target });
  expect(await run("save", { ...upload, version: "a" })).toBe("done");
  expect(request.mock.calls.map(([, part]) => [part.version, part.offset, part.length])).toEqual([
    ["a", 0, mediaPageBytes],
    ["a", mediaPageBytes, mediaPageBytes],
    ["a", 2 * mediaPageBytes, 17],
  ]);
  expect(page.send).toHaveBeenLastCalledWith(
    serverChannels.fileProgress,
    token,
    bytes.length,
    bytes.length,
  );
  expect(bytes.equals(await readFile(target))).toBe(true);
});

test.each(["unused", "taken"])(
  "a drive without hard links saves only to a free name (%s)",
  async (state) => {
    const racing = state === "taken";
    const { run, root, target } = await transfers(Buffer.from("new"));
    choose.mockResolvedValueOnce({ filePath: target });
    vi.mocked(link).mockImplementationOnce(async () => {
      if (racing) await writeFile(target, "other");
      throw Object.assign(new Error("Links unavailable"), { code: "EOPNOTSUPP" });
    });
    expect(await run("save")).toBe(racing ? "write" : "done");
    expect(await readFile(target, "utf8")).toBe(racing ? "other" : "new");
    expect(await readdir(root)).toEqual([upload.name]);
  },
);

test.each([
  ["Notes 12:30?.md", "Notes 12_30_.md"],
  ["aux.c", "_aux.c"],
  ["name. ", "name"],
])("only Windows needs to change %s", (name, windows) => {
  expect(safeFilename(name, "linux")).toBe(name);
  expect(safeFilename(name, "win32")).toBe(windows);
});

test("startup reclaims an interrupted copy and keeps live, replaced and unmarked files", async () => {
  const { run, root } = await transfers(Buffer.from("private copy"));
  const copy = async () => {
    expect(await run("copy")).toBe("done");
    return vi.mocked(publishFile).mock.calls.at(-1)!;
  };
  const [abandoned, , marker] = await copy();
  const [live] = await copy();
  const [changed, , changedMarker] = await copy();
  const other = await mkdtemp(join(root, "paste-"));
  await writeFile(join(other, "notes"), "unrelated");
  await writeFile(marker, "2147483647");
  await writeFile(changedMarker, "2147483647");
  await writeFile(changed, "edited");
  await transfers(Buffer.alloc(0), root);
  await vi.waitFor(async () => expect(await readdir(root)).toHaveLength(3));
  await expect(readFile(abandoned)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(live, "utf8")).toBe("private copy");
  expect(await readFile(changed, "utf8")).toBe("edited");
  expect(await readFile(join(other, "notes"), "utf8")).toBe("unrelated");
});

test("startup reclaims an abandoned copy after a remount changes the device number", async () => {
  const root = await mkdtemp(join(process.cwd(), ".media-file-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const folder = await mkdtemp(join(root, "paste-"));
  const path = join(folder, "notes.txt");
  await writeFile(path, "private copy");
  const before = await lstat(path, { bigint: true });
  before.dev += 1n;
  vi.mocked(lstat).mockResolvedValueOnce(before);
  const marker = await markPaste(path);
  await writeFile(marker, "2147483647");

  await reclaimPastes(root);
  expect(await readdir(root)).toEqual([]);
});

test("a refused clipboard publication cleans up its ownership marker too", async () => {
  const { run, root } = await transfers(Buffer.from("copy"));
  vi.mocked(publishFile).mockRejectedValueOnce(new Error("Clipboard unavailable"));
  expect(await run("copy")).toBe("clipboard");
  expect(await readdir(root)).toEqual([]);
});

test("zero-byte clipboard copies have private safe paths and native file formats", async () => {
  const { run, root } = await transfers(Buffer.alloc(0));
  expect(await run("copy", { ...upload, name: "../../folder\\lake one.zip" })).toBe("done");
  const path = vi.mocked(publishFile).mock.calls.at(-1)![0];
  expect(path.startsWith(join(root, "paste-"))).toBe(true);
  expect(path.endsWith("lake one.zip")).toBe(true);
  expect((await readFile(path)).length).toBe(0);
  const formats = linuxFormats(path);
  expect(formats["text/uri-list"]).toMatch(/^file:\/\/\/.*lake%20one.zip\r\n$/);
  expect(formats["x-special/gnome-copied-files"]).toBe("copy\n" + formats["text/uri-list"].trim());
  expect(windowsDrop).toContain("::SetFileDropList(");
  expect(windowsDrop).toContain("[IO.File]::Delete($env:WHALESHARK_COPY)");
  expect(safeFilename("x/..")).toBe("file");
  expect(safeFilename("CON.txt", "win32")).toBe("_CON.txt");
  expect(safeFilename("🎣".repeat(100) + ".gif")).toMatch(/\.gif$/);
});

test.each(["version", "size", "short", "connection", "stop"] as const)(
  "a %s change leaves the old destination untouched",
  async (reason) => {
    const { run, target, request, state, root, page } = await transfers(
      Buffer.alloc(mediaPageBytes + 1),
    );
    await writeFile(target, "previous");
    choose.mockResolvedValueOnce({ filePath: target });
    replace.mockResolvedValueOnce({ response: 1 });
    page.send.mockImplementationOnce(() => {
      if (reason === "connection") state.connection++;
      else if (reason === "stop") void run("stop");
      else
        request.mockResolvedValueOnce({
          outcome: "result",
          machine: remote,
          connection: 3,
          result: {
            size: mediaPageBytes + (reason === "size" ? 2 : 1),
            version: reason === "version" ? "b" : "a",
            data: reason === "short" ? "" : "YQ==",
          },
        });
    });
    expect(await run("save")).toBe(
      { connection: "lost", stop: "stopped", version: "changed", size: "changed", short: "read" }[
        reason
      ],
    );
    expect(await readFile(target, "utf8")).toBe("previous");
    expect(await readdir(root)).toEqual(["archive.zip"]);
    if (reason === "stop" || reason === "connection") expect(request).toHaveBeenCalledTimes(1);
  },
);

test("a stopped clipboard transfer never publishes a partial file", async () => {
  const { run, page, root } = await transfers(Buffer.alloc(mediaPageBytes + 2));
  page.send.mockImplementationOnce(() => void run("stop"));
  const before = vi.mocked(publishFile).mock.calls.length;
  expect(await run("copy")).toBe("stopped");
  expect(vi.mocked(publishFile).mock.calls.length).toBe(before);
  expect(await readdir(root)).toEqual([]);
});

test("a removed project stops original file lookup before any worktree or byte request", async () => {
  const session = {
    project: "p",
    agent: "fake",
    title: "Notes",
    state: "idle",
    created: 1,
    lastActivity: 1,
    request: null,
    worktree: { branch: "notes", state: "ready" },
  };
  const request = vi.fn().mockResolvedValueOnce({
    outcome: "result",
    machine: "local",
    connection: 3,
    result: {
      epoch: "test",
      seq: 2,
      reset: true,
      entities: [
        { kind: "session", id: "s", seq: 1, data: session },
        { kind: "project", id: "p", seq: 2, data: { removed: true } },
      ],
    },
  });
  const server = { request } as unknown as MachineServers;
  const source = { session: "s", path: "notes.txt" };
  expect(await originalFile(server, 3, source, undefined)).toBeUndefined();
  expect(request).toHaveBeenCalledExactlyOnceWith("directory.subscribe", {}, undefined, "local", 3);
});

test("a verified original stays inside the working folder and a Windows share uses the chosen system", async () => {
  const { root, target } = await transfers(Buffer.alloc(0));
  await writeFile(target, "test");
  expect(await insideFolder(root, "archive.zip")).toBe(target);
  expect(await insideFolder(root, "../file")).toBeUndefined();
  if (process.platform !== "win32") {
    await symlink("..", join(root, "out"));
    expect(await insideFolder(root, "out/file")).toBeUndefined();
  }
  expect(linuxShare("/home/river/project", "River")).toBe(
    "\\\\wsl.localhost\\River\\home\\river\\project",
  );
  expect(linuxShare("/home/../project", "River")).toBeUndefined();
});

test("declining replacement does not request any bytes", async () => {
  const { target, request, run } = await transfers(Buffer.from("new"));
  await writeFile(target, "keep");
  choose.mockResolvedValueOnce({ filePath: target });
  replace.mockResolvedValueOnce({ response: 0 });
  expect(await run("save")).toBe("stopped");
  expect(request).not.toHaveBeenCalled();
  expect(await readFile(target, "utf8")).toBe("keep");
});
