import { expect, test, vi } from "vite-plus/test";
import { installMedia } from "./media";
import type { BrowserWindow, IpcMain } from "electron";
import type { MachineServers } from "./ssh/machines";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { mediaPageBytes } from "@whaleshark/protocol";
const choose = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ dialog: { showSaveDialog: choose } }));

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
