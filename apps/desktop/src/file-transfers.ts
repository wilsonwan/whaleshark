import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { link, lstat, mkdtemp, open, rename, rmdir, unlink } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { mediaFeature, mediaPageBytes, methods } from "@whaleshark/protocol";
import { app, dialog, type BrowserWindow, type IpcMain } from "electron";
import { publishFile } from "./file-clipboard";
import { originalFile, useOriginal } from "./original-file";
import { markPaste, reclaimPastes } from "./paste-copies";
import { serverChannels } from "./server-channels";
import { localMachine } from "./server-state";
import type { MachineServers } from "./ssh/machines";
import { fromOwnPage } from "./window-controls";
import type { LinuxHere } from "./wsl/local";

export function safeFilename(name: string, platform: NodeJS.Platform = process.platform) {
  const windows = platform === "win32";
  let leaf = (name.split(windows ? /[\\/]/ : "/").at(-1) ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "_");
  if (windows) {
    leaf = leaf.replace(/[<>:"|?*]/g, "_").replace(/[ .]+$/, "");
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(\.|$)/i.test(leaf)) leaf = "_" + leaf;
  }
  if (!leaf || leaf === "." || leaf === "..") return "file";
  const limit = windows ? 240 : 255;
  if (Buffer.byteLength(leaf) <= limit) return leaf;
  const extension = extname(leaf);
  const tail = Buffer.byteLength(extension) < 120 ? extension : "";
  let short = "";
  for (const point of leaf) {
    if (Buffer.byteLength(short + point + tail) > limit) break;
    short += point;
  }
  return short + tail;
}

const existing = async (path: string) =>
  lstat(path, { bigint: true }).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });

async function publishNew(path: string, target: string, current: () => boolean) {
  try {
    await link(path, target);
    return path;
  } catch (error) {
    if (!current() || (error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw error;
  }

  // FAT and some network mounts support exclusive creation and rename but not hard links.
  const reservation = await open(target, "wx", 0o600);
  let saved: BigIntStats;
  try {
    saved = await reservation.stat({ bigint: true });
  } finally {
    await reservation.close();
  }
  async function reserved() {
    const now = await existing(target);
    return (
      now?.dev === saved.dev &&
      now.ino === saved.ino &&
      now.ctimeNs === saved.ctimeNs &&
      now.size === 0n
    );
  }
  try {
    if (!(await reserved()) || !current()) throw new Error("Destination changed");
    await rename(path, target);
  } catch (error) {
    if (await reserved()) await unlink(target);
    throw error;
  }
}

async function destination(window: BrowserWindow, name: string) {
  const choice = await dialog.showSaveDialog(window, {
    defaultPath: name,
    properties: ["showOverwriteConfirmation"],
  });
  if (choice.canceled || !choice.filePath) return;
  const target = choice.filePath;
  const before = await existing(target);
  if (
    before &&
    (!before.isFile() ||
      (
        await dialog.showMessageBox(window, {
          type: "warning",
          buttons: ["Cancel", "Replace"],
          defaultId: 0,
          cancelId: 0,
          message: "Replace the existing file?",
          detail: target,
        })
      ).response !== 1)
  )
    return;
  return { target, before };
}

export function installFileTransfers(
  ipc: IpcMain,
  window: BrowserWindow,
  server: MachineServers,
  linux?: LinuxHere,
) {
  void reclaimPastes(app.getPath("userData")).catch(() => undefined);
  const active = new Map<string, AbortController>();
  const page = window.webContents;
  function stopAll() {
    for (const job of active.values()) job.abort();
  }
  page.on("did-navigate", stopAll);
  page.on("destroyed", stopAll);
  ipc.handle(
    serverChannels.fileAction,
    async (
      event,
      action: unknown,
      id: unknown,
      input: unknown,
      machine: unknown,
      connection: unknown,
    ) => {
      if (
        window.isDestroyed() ||
        !fromOwnPage(window, event) ||
        typeof id !== "string" ||
        !/^[\da-f-]{36}$/.test(id)
      )
        return;
      if (action === "stop") {
        active.get(id)?.abort();
        return;
      }
      if (
        active.has(id) ||
        typeof machine !== "string" ||
        !/^(?:local|[a-f0-9]{12})$/.test(machine) ||
        typeof connection !== "number" ||
        !Number.isSafeInteger(connection) ||
        connection < 1 ||
        !input ||
        typeof input !== "object" ||
        !("name" in input) ||
        typeof input.name !== "string" ||
        !input.name ||
        input.name.length > 4096 ||
        !("source" in input)
      )
        return;
      const params = methods["media.read"].params.safeParse({
        source: input.source,
        version: "version" in input ? input.version : undefined,
        offset: 0,
        length: mediaPageBytes,
      });
      if (!params.success || "mission" in params.data.source) return;
      const { source } = params.data;
      const name = safeFilename("path" in source ? source.path : input.name);
      const job = new AbortController();
      active.set(id, job);
      function current() {
        const state = server.getState(machine);
        return (
          !job.signal.aborted &&
          !window.isDestroyed() &&
          state?.state === "connected" &&
          state.machine === machine &&
          state.connection === connection &&
          state.features.includes(mediaFeature)
        );
      }
      const lost = () => (job.signal.aborted ? "stopped" : "lost");
      let publishing = false;
      let partial: string | undefined;
      let folder: string | undefined;
      let marker: string | undefined;
      try {
        if (!current()) return lost();
        if (action === "available" || action === "editor" || action === "reveal") {
          if (machine !== localMachine || !("session" in source)) return;
          return await useOriginal(window, action, async () => {
            if (!current()) return;
            const path = await originalFile(server, connection, source, params.data.version, linux);
            return current() ? path : undefined;
          });
        }
        if (action !== "save" && action !== "copy") return;
        const place = action === "save" ? await destination(window, name) : undefined;
        if (action === "save" && !place) return "stopped";
        if (!current()) return lost();
        if (place?.before && machine === localMachine && "session" in source) {
          const original = await originalFile(
            server,
            connection,
            source,
            params.data.version,
            linux,
          );
          if (!original) return "read";
          const info = await lstat(original, { bigint: true });
          if (place.before.dev === info.dev && place.before.ino === info.ino) return "same";
          if (!current()) return lost();
        }
        if (!place) folder = await mkdtemp(join(app.getPath("userData"), "paste-"));
        const path = place
          ? join(dirname(place.target), randomUUID() + ".part")
          : join(folder!, name);
        const file = await open(path, "wx", 0o600);
        partial = path;
        try {
          let version = params.data.version;
          let size: number | undefined;
          let offset = 0;
          do {
            if (!current()) return lost();
            const length =
              size === undefined ? mediaPageBytes : Math.min(size - offset, mediaPageBytes);
            const reply = await server.request(
              "media.read",
              { source, offset, length, version },
              undefined,
              machine,
              connection,
            );
            if (
              !current() ||
              reply.outcome === "failure" ||
              reply.machine !== machine ||
              reply.connection !== connection
            )
              return lost();
            if (reply.outcome === "error")
              return reply.code === "changed"
                ? "changed"
                : reply.code === "not_found"
                  ? "missing"
                  : "read";
            const parsed = methods["media.read"].result.safeParse(reply.result);
            if (!parsed.success) return "read";
            const part = parsed.data;
            size ??= part.size;
            version ??= part.version;
            if (part.size !== size || part.version !== version) return "changed";
            const data = Buffer.from(part.data, "base64");
            if (data.length !== Math.min(length, size - offset)) return "read";
            await file.writeFile(data);
            offset += data.length;
            if (!current()) return lost();
            page.send(serverChannels.fileProgress, id, offset, size);
          } while (offset < size);
          await file.sync();
        } finally {
          await file.close();
        }
        if (place) {
          const before = place.before;
          const now = await existing(place.target);
          if (!current()) return lost();
          if (before) {
            if (before.ino !== now?.ino || before.dev !== now.dev || before.ctimeNs !== now.ctimeNs)
              return "write";
            await rename(path, place.target);
            partial = undefined;
          } else partial = await publishNew(path, place.target, current);
        } else {
          if (!current()) return lost();
          marker = await markPaste(path);
          if (!current()) return lost();
          publishing = true;
          await publishFile(path, current, marker);
          partial = marker = folder = undefined;
        }
        return "done";
      } catch {
        if (!current()) return lost();
        return action === "editor"
          ? "editor"
          : action === "available" || action === "reveal"
            ? "missing"
            : publishing
              ? "clipboard"
              : "write";
      } finally {
        active.delete(id);
        if (partial) await unlink(partial).catch(() => undefined);
        if (marker) await unlink(marker).catch(() => undefined);
        if (folder) await rmdir(folder).catch(() => undefined);
      }
    },
  );
}
