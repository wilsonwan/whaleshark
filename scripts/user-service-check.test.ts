import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { defaultServiceContext, type ServiceContext } from "../apps/server/src/service.ts";
import { checkUserService } from "./user-service-check.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-check-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the check refuses to run when the unit is already installed, before touching anything", async () => {
  const unitDir = join(root, "config", "systemd", "user");
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(join(unitDir, "whaleshark-server.service"), "[Unit]\n");
  const context: ServiceContext = {
    ...defaultServiceContext(),
    // No systemctl can be found, so any call would fail differently.
    env: { PATH: join(root, "empty"), XDG_CONFIG_HOME: join(root, "config") },
    home: join(root, "home"),
  };
  const lines: string[] = [];
  await expect(checkUserService(context, (line) => lines.push(line))).rejects.toThrow(
    /already installed/,
  );
  expect(lines).toEqual([]);
});
