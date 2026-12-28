import { spawnSync } from "node:child_process";
import { beforeAll } from "vite-plus/test";

const firstStartMs = 60_000;
/** Less than the hook has, so that a Chrome that hangs is ended and named as the cause. */
const chromeMs = firstStartMs - 5_000;

export const chrome = process.env.CHROME_BIN ?? "google-chrome";
export const hasChrome = spawnSync(chrome, ["--version"]).status === 0;

/**
 * Starts Chrome once before the tests of a file. Its first start on a computer is slow, and must not
 * count towards the first test.
 */
export function startChromeFirst(): void {
  beforeAll(() => {
    if (!hasChrome) return;
    const { error } = spawnSync(
      chrome,
      ["--headless", "--no-first-run", "--dump-dom", "about:blank"],
      { stdio: "ignore", timeout: chromeMs, killSignal: "SIGKILL" },
    );
    if (error)
      throw new Error(`The first start of Chrome did not end within ${chromeMs / 1000} seconds`, {
        cause: error,
      });
  }, firstStartMs);
}
