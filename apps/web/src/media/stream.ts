import {
  mediaResponse,
  mediaTypeFor,
  type MediaStreamInfo,
  type ReadPart,
} from "@whaleshark/protocol";
import { giveFile } from "../ui/give-file";
import { startupDesktop } from "../desktop";
import workerUrl from "./worker.ts?worker&url";

export interface Playback {
  version?: string;
  url: string;
  close: () => void;
  save: () => Promise<boolean>;
}

async function control() {
  const service = navigator.serviceWorker;
  await service.register(workerUrl, { type: "module", scope: "/" });
  if (!service.controller)
    await new Promise<void>((resolve) =>
      service.addEventListener("controllerchange", () => resolve(), { once: true }),
    );
  return service;
}

/** Saves a file that the desktop app does not play, and so does not serve. */
async function saveWhole(info: MediaStreamInfo, read: ReadPart) {
  try {
    giveFile(info.name, await mediaResponse(null, info, read).blob());
    return true;
  } catch {
    return false;
  }
}

export async function stream(
  info: MediaStreamInfo,
  machine: string,
  connection: number,
  read: ReadPart,
): Promise<Playback> {
  const desktop = startupDesktop.media;
  if (desktop && location.protocol === "file:") {
    if (!mediaTypeFor(info.name))
      return { url: "", close: () => {}, save: () => saveWhole(info, read) };
    const url = await desktop("open", info, machine, connection);
    if (typeof url !== "string" || !url.startsWith("file:///whaleshark-media/"))
      throw new Error("Could not open the file.");
    return {
      version: info.version,
      url,
      close: () => void desktop("close", url),
      save: async () => (await desktop("save", url)) === true,
    };
  }
  const service = await control();
  const url = new URL("/whaleshark-media/" + crypto.randomUUID(), location.href).href;
  function answer(event: MessageEvent<{ url: string; offset?: number; length: number }>) {
    if (event.source !== service.controller || event.data?.url !== url) return;
    const port = event.ports[0];
    const { offset, length } = event.data;
    if (offset === undefined) port.postMessage(info);
    else
      void read(offset, length).then(
        (bytes) => port.postMessage(bytes, [bytes.buffer]),
        () => port.postMessage(undefined),
      );
  }
  service.addEventListener("message", answer);
  return {
    version: info.version,
    url,
    close: () => service.removeEventListener("message", answer),
    save: async () => {
      const key = crypto.randomUUID();
      try {
        const folder = await navigator.storage.getDirectory();
        const file = await folder.getFileHandle(key, { create: true });
        try {
          await mediaResponse(null, info, read).body!.pipeTo(await file.createWritable());
          giveFile(info.name, await file.getFile());
          setTimeout(() => void folder.removeEntry(key), 60000);
          return true;
        } catch {
          await folder.removeEntry(key);
          return false;
        }
      } catch {
        return false;
      }
    },
  };
}
