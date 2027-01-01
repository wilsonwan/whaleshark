import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vite-plus/test";
import { pageOpener } from "./page-opener.ts";

const exec = promisify(execFile);

test.runIf(process.platform === "linux")(
  "the private opener prints links without a listener and passes files to the old opener",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ws-open-"));
    const opener = pageOpener(dir, vi.fn());
    try {
      expect(opener).toBeDefined();
      writeFileSync(join(dir, "xdg-open"), '#!/bin/sh\nprintf "file %s" "$1"\n', { mode: 0o700 });
      const env: Record<string, string> = { PATH: dir + ":/usr/bin:/bin" };
      opener!.install(env);
      const custom = { PATH: dir, BROWSER: "custom --flag %s" };
      opener!.install(custom);
      expect(custom.BROWSER).toBe("custom --flag %s");
      const file = await exec("xdg-open", ["a b.txt"], { env });
      expect(file.stdout).toBe("file a b.txt");
      const other = await exec("xdg-open", ["mailto:person@example.org"], { env });
      expect(other.stdout).toBe("file mailto:person@example.org");
      opener!.close();
      const url = "http://localhost:4321/sign-in?from=terminal#continue";
      const direct = await exec("xdg-open", [url], { env });
      expect(direct.stdout).toBe(url + "\n");
      const browser = await exec("python3", ["-m", "webbrowser", url], { env });
      expect(browser.stdout).toContain(url);
    } finally {
      opener?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.runIf(process.platform === "linux")(
  "the opener sends the terminal identity and original URL, never a destination session",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ws-open-"));
    const open = vi.fn();
    const opener = pageOpener(dir, open);
    try {
      const env: Record<string, string> = {
        PATH: "/usr/bin:/bin",
        WHALESHARK_TERMINAL: "t-1",
        WHALESHARK_TERMINAL_LAUNCH: "x".repeat(32),
      };
      opener!.install(env);
      const url = "http://localhost:4321/π?from=terminal#continue";
      await exec("xdg-open", [url], { env });
      await exec("xdg-open", ["https://me@host"], { env });
      expect(open.mock.calls).toEqual([["t-1", env.WHALESHARK_TERMINAL_LAUNCH, url]]);
    } finally {
      opener?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.runIf(process.platform === "linux")(
  "xdg-open still invokes the configured browser for web addresses",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "ws-browser-"));
    const opener = pageOpener(dir, vi.fn());
    try {
      writeFileSync(join(dir, "xdg-open"), '#!/bin/sh\nexec "$BROWSER" "$@"\n', { mode: 0o700 });
      writeFileSync(join(dir, "my-browser"), '#!/bin/sh\nprintf "custom %s" "$1"\n', {
        mode: 0o700,
      });
      const env = { PATH: dir + ":/usr/bin:/bin", BROWSER: "my-browser" };
      opener!.install(env);
      const url = "http://localhost:4321/x";
      expect((await exec("xdg-open", [url], { env })).stdout).toBe("custom " + url);
      const shell: Record<string, string> = { PATH: env.PATH };
      opener!.install(shell);
      shell.BROWSER = "my-browser";
      expect((await exec("xdg-open", [url], { env: shell })).stdout).toBe("custom " + url);
    } finally {
      opener?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
