import { mediaPageBytes, mediaFeature } from "@whaleshark/protocol";
import { startupDesktop } from "../desktop";
import { giveFile } from "../ui/give-file";
import type { SessionSource, ConnectionStatus } from "./data";
import { splitId } from "./whole-id";

export interface TransferFile {
  source: { session: string; path: string } | { attachment: string };
  name: string;
  version?: string;
}

export function computer(status: ConnectionStatus) {
  if (
    status.source === "server" &&
    status.live &&
    status.state.state === "connected" &&
    status.state.features.includes(mediaFeature)
  ) {
    const { machine, connection } = status.state;
    return { machine, connection, label: status.machine || machine };
  }
}
type Computer = NonNullable<ReturnType<typeof computer>>;
type Progress = (done: number, total: number) => void;
export type Operation = "save" | "copy" | "available" | "editor" | "reveal";

export async function transfer(
  server: Pick<SessionSource, "getConnection" | "readMedia">,
  owner: Computer,
  file: TransferFile,
  action: Operation,
  signal: AbortSignal,
  progress: Progress,
) {
  const current = () => {
    signal.throwIfAborted();
    const status = computer(server.getConnection());
    return status?.machine === owner.machine && status.connection === owner.connection;
  };
  const { source, name } = file;
  const parsed = "session" in source ? splitId(source.session) : undefined;
  if (!current() || (parsed && parsed.machine !== owner.machine)) return "lost";
  const desktop = startupDesktop.fileAction;
  if (desktop) {
    const id = crypto.randomUUID();
    const stop = () => void Promise.resolve(desktop("stop", id)).catch(() => undefined);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const input =
        parsed && "path" in source
          ? { ...file, source: { session: parsed.id, path: source.path } }
          : file;
      const answer = await desktop(
        action,
        id,
        input,
        owner.machine,
        owner.connection,
        (part: unknown) => {
          if (
            !signal.aborted &&
            part &&
            typeof part === "object" &&
            "done" in part &&
            "total" in part &&
            typeof part.done === "number" &&
            typeof part.total === "number"
          )
            progress(part.done, part.total);
        },
      );
      return typeof answer === "string" ? answer : "read";
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
  if (action !== "save") return "read";
  let version = file.version;
  let size: number | undefined;
  let offset = 0;
  let folder: FileSystemDirectoryHandle | undefined;
  let handle: FileSystemFileHandle | undefined;
  let writer: FileSystemWritableFileStream | undefined;
  const key = crypto.randomUUID();
  try {
    do {
      if (!current()) return "lost";
      const length = size === undefined ? mediaPageBytes : Math.min(size - offset, mediaPageBytes);
      const reply = await server.readMedia(source, { offset, length, version });
      if (!current()) return "lost";
      if (!reply.ok) {
        switch (reply.failure.code) {
          case "changed":
            return "changed";
          case "not_found":
          case "attachment_missing":
            return "missing";
          case "not_connected":
          case "connection_lost":
            return "lost";
          default:
            return "read";
        }
      }
      const part = reply.value;
      version ??= part.version;
      size ??= part.size;
      if (part.version !== version || part.size !== size) return "changed";
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        part.bytes.length !== Math.min(length, size - offset)
      )
        return "read";
      if (size <= mediaPageBytes) {
        giveFile(name, new Blob([part.bytes]));
        return "done";
      }
      if (!writer) {
        folder = await navigator.storage.getDirectory();
        handle = await folder.getFileHandle(key, { create: true });
        writer = await handle.createWritable();
      }
      await writer.write(part.bytes);
      offset += part.bytes.length;
      progress(offset, size);
    } while (offset < size);
    await writer.close();
    writer = undefined;
    const saved = await handle!.getFile();
    if (!current()) return "lost";
    giveFile(name, saved);
    const storage = folder!;
    setTimeout(() => void storage.removeEntry(key).catch(() => undefined), 60000);
    folder = undefined;
    return "done";
  } catch {
    return signal.aborted ? "stopped" : "write";
  } finally {
    await writer?.abort().catch(() => undefined);
    await folder?.removeEntry(key).catch(() => undefined);
  }
}
