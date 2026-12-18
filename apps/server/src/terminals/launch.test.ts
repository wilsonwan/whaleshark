import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import {
  findProgram,
  hostEntryPath,
  hostLaunch,
  hostUnitName,
  type LaunchContext,
} from "./launch.ts";

const dataDir = "/home/ada/.whaleshark";
const underService = { INVOCATION_ID: "5f1c", PATH: "/usr/local/bin:/usr/bin" };
const found = () => "/usr/bin/systemd-run";

function launch(overrides: Partial<LaunchContext>) {
  return hostLaunch({
    serviceManager: true,
    env: underService,
    dataDir,
    nodePath: "/usr/bin/node",
    findProgram: found,
    ...overrides,
  });
}

describe("how the server starts a terminal host", () => {
  test("under the service manager, as its own transient user unit", () => {
    const unit = `whaleshark-terminals-${createHash("sha256").update(dataDir).digest("hex").slice(0, 12)}`;
    expect(launch({})).toEqual({
      kind: "unit",
      unit,
      command: "/usr/bin/systemd-run",
      args: [
        "--user",
        "--collect",
        "--quiet",
        `--unit=${unit}`,
        "/usr/bin/node",
        "--disable-sigusr1",
        hostEntryPath,
        "--data",
        dataDir,
      ],
    });
    expect(hostUnitName(dataDir)).toMatch(/^whaleshark-terminals-[0-9a-f]{12}$/);
  });

  test("detached when the server may not use the service manager, as through the test entry", () => {
    expect(launch({ serviceManager: false })).toEqual({
      kind: "detached",
      command: "/usr/bin/node",
      args: ["--disable-sigusr1", hostEntryPath, "--data", dataDir],
    });
  });

  test("detached when WHALESHARK_TERMINAL_HOST is detached", () => {
    expect(launch({ env: { ...underService, WHALESHARK_TERMINAL_HOST: "detached" } }).kind).toBe(
      "detached",
    );
  });

  test("detached outside a service, or without systemd-run on the PATH", () => {
    expect(launch({ env: { PATH: underService.PATH } }).kind).toBe("detached");
    expect(launch({ findProgram: () => undefined }).kind).toBe("detached");
  });

  test("finds a program on the PATH only where it is executable", () => {
    const folder = mkdtempSync(join(tmpdir(), "ws-path-"));
    try {
      writeFileSync(join(folder, "plain"), "", { mode: 0o644 });
      writeFileSync(join(folder, "runnable"), "", { mode: 0o755 });
      const path = `/nonexistent::${folder}`;
      expect(findProgram("runnable", path)).toBe(join(folder, "runnable"));
      expect(findProgram("plain", path)).toBeUndefined();
      expect(findProgram("runnable", undefined)).toBeUndefined();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
