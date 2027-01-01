import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { mediaResponse, mediaStreamSchema, mediaTypeFor, methods } from "@whaleshark/protocol";
import { net, dialog, type BrowserWindow, type IpcMain } from "electron";
import { installFileTransfers } from "./file-transfers";
import type { LinuxHere } from "./wsl/local";
import { serverChannels } from "./server-channels";
import type { MachineServers } from "./ssh/machines";
import { fromOwnPage } from "./window-controls";

export function installMedia(
  ipc: IpcMain,
  window: BrowserWindow,
  server: MachineServers,
  linux?: LinuxHere,
) {
  const prefix = "file:///whaleshark-media/";
  const streams = new Map<string, { name: string; serve: (range: string | null) => Response }>();
  const page = window.webContents;
  page.on("did-navigate", () => streams.clear());
  page.session.protocol.handle(
    "file",
    (request) =>
      streams.get(request.url)?.serve(request.headers.get("Range")) ??
      (request.url.startsWith(prefix)
        ? new Response(null, { status: 404 })
        : net.fetch(request.url, { bypassCustomProtocolHandlers: true })),
  );
  ipc.handle(serverChannels.media, async (event, action, input, machine, connection) => {
    if (window.isDestroyed() || !fromOwnPage(window, event)) return;
    if (action === "close" && typeof input === "string") return streams.delete(input);
    if (action === "save" && typeof input === "string") {
      const stream = streams.get(input);
      if (!stream) return false;
      try {
        const choice = await dialog.showSaveDialog(window, { defaultPath: basename(stream.name) });
        if (!choice.canceled && choice.filePath) {
          const partial = join(dirname(choice.filePath), randomUUID() + ".part");
          try {
            await pipeline(
              stream.serve(null).body!,
              createWriteStream(partial, { flags: "wx", mode: 0o600 }),
            );
            await rename(partial, choice.filePath);
          } finally {
            await rm(partial, { force: true });
          }
        }
        return true;
      } catch {
        return false;
      }
    }
    const parsed = mediaStreamSchema.safeParse(input);
    if (action !== "open" || !parsed.success || !mediaTypeFor(parsed.data.name)) return;
    const info = parsed.data;
    const url = prefix + randomUUID();
    const read = async (offset: number, length: number) => {
      const params = { source: info.source, version: info.version, offset, length };
      const reply = await server.request("media.read", params, undefined, machine, connection);
      if (reply.outcome !== "result") throw new Error("Could not read the file.");
      const part = methods["media.read"].result.parse(reply.result);
      if (part.size !== info.size || part.version !== info.version)
        throw new Error("The file changed.");
      return Uint8Array.from(Buffer.from(part.data, "base64"));
    };
    streams.set(url, { name: info.name, serve: (range) => mediaResponse(range, info, read) });
    return url;
  });
  installFileTransfers(ipc, window, server, linux);
}
