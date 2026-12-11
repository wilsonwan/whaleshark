import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

test("the check of a bundle refuses to run when the program folder exists, before touching anything", async () => {
  const program = join(root, "share", "whaleshark", "server");
  mkdirSync(program, { recursive: true });
  const context: ServiceContext = {
    ...defaultServiceContext(),
    env: {
      PATH: join(root, "empty"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_DATA_HOME: join(root, "share"),
    },
    home: join(root, "home"),
  };
  const lines: string[] = [];
  await expect(
    checkUserService(context, (line) => lines.push(line), {
      kind: "bundle",
      dir: join(root, "bundle"),
    }),
  ).rejects.toThrow(`The program folder ${program} exists`);
  expect(lines).toEqual([]);
  expect(readdirSync(program)).toEqual([]);
});
