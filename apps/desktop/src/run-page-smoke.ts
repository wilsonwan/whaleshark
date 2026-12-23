import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDisplay, endOfElectron } from "../../../scripts/electron-process.ts";
import { smokeResult } from "./smoke-timing.ts";

export async function pageSmoke() {
  const home = await mkdtemp(join(tmpdir(), "page-smoke-"));
  try {
    const env = {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_CACHE_HOME: join(home, "cache"),
      XDG_DATA_HOME: join(home, "data"),
      TMPDIR: home,
    };
    const profile = join(home, "profile");
    await Promise.all(
      [profile, join(home, "downloads"), join(home, "logs"), env.XDG_DATA_HOME].map((path) =>
        mkdir(path),
      ),
    );
    const started = Date.now();
    const end = await endOfElectron(
      [
        "--user-data-dir=" + profile,
        "--host-resolver-rules=MAP *.listener.test 127.0.0.1",
        "--allow-loopback-in-peer-connection",
        "--disable-features=WebRtcHideLocalIpsWithMdns",
        "--no-proxy-server",
        "--log-level=3",
      ],
      {
        env,
        timeoutMs: 120000,
        display: checkDisplay(process.env),
        entry: fileURLToPath(new URL("../dist/page-smoke.cjs", import.meta.url)),
      },
    );
    const { passed, report } = smokeResult(profile, started, end);
    process.stderr.write(report);
    return passed ? 0 : end.code || 1;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
