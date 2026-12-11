import { lstatSync, mkdirSync } from "node:fs";
import { join, isAbsolute } from "node:path";

export const maxControlPathBytes = 100;

export interface PrivateFolderOptions {
  env: NodeJS.ProcessEnv;
  uid: number;
  tmpdir: string;
  instance: string;
}

export function privateFolderPath({ env, uid, tmpdir, instance }: PrivateFolderOptions): string {
  const runtime = env.XDG_RUNTIME_DIR;
  if (runtime !== undefined && isAbsolute(runtime)) return join(runtime, `whaleshark-${instance}`);
  return join(tmpdir, `whaleshark-${uid}-${instance}`);
}

export type PrivateFolderResult = { ok: true } | { ok: false; message: string };

export function ensurePrivateFolder(path: string, uid: number): PrivateFolderResult {
  const refuse = (reason: string): PrivateFolderResult => ({
    ok: false,
    message: `The private folder ${path} cannot be used: ${reason}.`,
  });
  try {
    mkdirSync(path, { mode: 0o700 });
    return { ok: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      return refuse((error as NodeJS.ErrnoException).code ?? "it cannot be made");
    }
  }
  let stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    return refuse((error as NodeJS.ErrnoException).code ?? "it cannot be read");
  }
  if (!stats.isDirectory()) return refuse("it is not a folder");
  if (stats.uid !== uid) return refuse("it belongs to another user");
  if ((stats.mode & 0o077) !== 0) return refuse("its mode lets other users in");
  return { ok: true };
}

export type ControlPathResult = { ok: true; path: string } | { ok: false; message: string };

export function controlPathFor(folder: string, id: string): ControlPathResult {
  const path = join(folder, `${id}.ctl`);
  if (Buffer.byteLength(path) > maxControlPathBytes) {
    return {
      ok: false,
      message: `The control socket path ${path} is longer than ${maxControlPathBytes} bytes.`,
    };
  }
  return { ok: true, path };
}
