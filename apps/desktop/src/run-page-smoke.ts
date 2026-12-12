import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runElectron } from "../../../scripts/electron-process.ts";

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
    return await runElectron(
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
        headless:
          process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY,
        entry: fileURLToPath(new URL("../dist/page-smoke.cjs", import.meta.url)),
      },
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
