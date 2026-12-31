import { expect, vi } from "vite-plus/test";
import { prepareDataDir, type DataDirSystem } from "./data-dir.ts";
import { exitCode } from "./exit.ts";

export function system(platform: NodeJS.Platform, folder?: unknown) {
  return {
    platform,
    getuid: vi.fn(() => process.getuid?.()),
    windows: {
      read: vi.fn(async (_path: string) => JSON.stringify(folder ?? {})),
      create: vi.fn(async (_path: string) => {}),
      realpath: vi.fn((path: string) => path),
    },
  };
}

export async function refused(path: string, system: DataDirSystem, reason: RegExp) {
  const result = prepareDataDir(path, system);
  await expect(result).rejects.toMatchObject({
    name: "ExitError",
    exitCode: exitCode.unusable,
  });
  await expect(result).rejects.toThrow(path);
  await expect(result).rejects.toThrow(reason);
}
