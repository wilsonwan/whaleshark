import { lstatSync, mkdirSync } from "node:fs";
import { join, isAbsolute } from "node:path";

/** OpenSSH's own limit for a control socket's path is a little over this. */
export const maxControlPathBytes = 100;

export interface PrivateFolderOptions {
  env: NodeJS.ProcessEnv;
  uid: number;
  tmpdir: string;
  /** `app` for the default instance, else the instance's id. */
  instance: string;
}

/** `$XDG_RUNTIME_DIR/whaleshark-<instance>` when that is absolute, else under the temp folder. */
export function privateFolderPath({ env, uid, tmpdir, instance }: PrivateFolderOptions): string {
  const runtime = env.XDG_RUNTIME_DIR;
  if (runtime !== undefined && isAbsolute(runtime)) return join(runtime, `whaleshark-${instance}`);
  return join(tmpdir, `whaleshark-${uid}-${instance}`);
}

export type PrivateFolderResult = { ok: true } | { ok: false; message: string };

/**
  Makes the folder with mode 0700. One that exists is refused when it is not a folder, belongs to
  another user, or lets anyone but its owner in.
*/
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

/** The control socket for a machine, or the message for a path OpenSSH cannot use. */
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
