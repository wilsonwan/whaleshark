import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { withSmokeMachine } from "./smoke-machine";
import { temporaryFolder } from "./test-support";

let root: string;
let remove: () => Promise<void>;
beforeEach(async () => ({ path: root, remove } = await temporaryFolder()));
afterEach(() => remove());

const link = (env: NodeJS.ProcessEnv) =>
  execFileSync("ssh", ["--", "127.0.0.1", "true"], { env }).toString();

async function run(links: number, result: number, env: NodeJS.ProcessEnv = {}) {
  const reports: string[] = [];
  let given: NodeJS.ProcessEnv = {};
  const code = await withSmokeMachine(
    "/nonexistent",
    async (checkEnv) => {
      given = checkEnv;
      expect(existsSync(checkEnv.XDG_RUNTIME_DIR!)).toBe(true);
      for (let at = 0; at < links; at++) link(checkEnv);
      return result;
    },
    { env: { PATH: process.env.PATH, ...env }, root, report: (text) => reports.push(text) },
  );
  return { code, reports, given };
}

test("passes a check that used the stand-in ssh for one link, and leaves nothing behind", async () => {
  const { code, reports, given } = await run(1, 0);
  expect([code, reports]).toEqual([0, []]);
  expect(dirname(dirname(given.XDG_RUNTIME_DIR!))).toBe(root);
  expect(readdirSync(root)).toEqual([]);
});

test.each([0, 2])("fails a check that passed after %i links", async (links) => {
  const { code, reports } = await run(links, 0);
  expect(code).toBe(1);
  expect(reports).toEqual([`The app started the stand-in ssh for ${links} links, not 1\n`]);
});

test("keeps the code of a check that failed", async () => {
  expect((await run(0, 7)).code).toBe(7);
});

test("the Wayland display stays reachable from the temporary runtime folder", async () => {
  const at = async (display: string) =>
    (await run(1, 0, { XDG_RUNTIME_DIR: "/run/user/7", WAYLAND_DISPLAY: display })).given
      .WAYLAND_DISPLAY;
  expect(await at("wayland-0")).toBe("/run/user/7/wayland-0");
  expect(await at("/other/wayland-1")).toBe("/other/wayland-1");
});
