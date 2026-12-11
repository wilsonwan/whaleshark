import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setStandIn, standInLinks, writeServerShim, writeStandInSsh } from "./stand-in.ts";

const serverMain = fileURLToPath(new URL("../../../server/src/main.ts", import.meta.url));

/** `WAYLAND_DISPLAY` is a name in `XDG_RUNTIME_DIR` or a path, so a new folder needs the path. */
function withRuntimeDir(env: NodeJS.ProcessEnv, runtimeDir: string): NodeJS.ProcessEnv {
  const { WAYLAND_DISPLAY: display, XDG_RUNTIME_DIR: before } = env;
  return {
    ...env,
    XDG_RUNTIME_DIR: runtimeDir,
    ...(display && before && !isAbsolute(display)
      ? { WAYLAND_DISPLAY: join(before, display) }
      : {}),
  };
}

/**
  Runs a check in an environment whose `ssh` is the stand-in, which reaches the server on the
  data folder through the real `attach`. A check that passed still fails unless the app used that
  `ssh` for exactly one link.
*/
export async function withSmokeMachine(
  dataDir: string,
  check: (env: NodeJS.ProcessEnv) => Promise<number>,
  options: { env?: NodeJS.ProcessEnv; root?: string; report?: (text: string) => void } = {},
): Promise<number> {
  const env = options.env ?? process.env;
  const report = options.report ?? ((text) => process.stderr.write(text));
  const folder = await mkdtemp(join(options.root ?? tmpdir(), "ws-smoke-ssh-"));
  try {
    const home = join(folder, "home");
    const runtimeDir = join(folder, "run");
    await mkdir(runtimeDir, { mode: 0o700 });
    writeServerShim(home, { main: serverMain, dataDir });
    const bin = writeStandInSsh(join(folder, "bin"));
    setStandIn(bin, { home });
    const result = await check({
      ...withRuntimeDir(env, runtimeDir),
      PATH: `${bin}:${env.PATH}`,
    });
    const links = standInLinks(bin).length;
    if (result === 0 && links !== 1) {
      report(`The app started the stand-in ssh for ${links} links, not 1\n`);
      return 1;
    }
    return result;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
