import { videoProgram } from "../apps/server/src/devices/video-program.ts";
import { ensureArchive, nodeCacheDir } from "./node-runtime.ts";

/** Without it, a server from the source shows devices as single images. */
export async function downloadVideoProgram(cacheDir = nodeCacheDir()): Promise<void> {
  await ensureArchive({ ...videoProgram, cacheDir }).catch((error: unknown) => {
    console.warn(`No live video of devices: ${(error as Error).message}`);
  });
}
