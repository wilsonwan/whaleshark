import { statfs } from "node:fs/promises";

export interface WindowsDrive {
  letter: string;
  /** In KiB, as Linux tells its own. */
  free: number;
}

/** The free bytes that this person may use at a path. */
export type ReadFree = (path: string) => Promise<number>;

const readMs = 5000;
const readFree: ReadFree = async (path) => {
  const { bavail, bsize } = await statfs(path);
  return bavail * bsize;
};

/** The drive that a folder of Windows is on. Undefined when Windows does not say in time. */
export async function windowsDrive(
  folder: string | undefined,
  read: ReadFree = readFree,
): Promise<WindowsDrive | undefined> {
  const path = folder?.replace(/^\\\\\?\\/, "");
  const letter = path && /^([a-z]):\\/i.exec(path)?.[1]?.toUpperCase();
  if (!letter) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const bytes = await Promise.race([
      read(path),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), readMs);
      }),
    ]);
    if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return;
    return { letter, free: Math.floor(bytes / 1024) };
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}
