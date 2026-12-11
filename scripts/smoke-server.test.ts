import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import {
  connectProtocolClient,
  isolatedEnvironment,
  removeIsolatedEnvironment,
} from "../apps/server/src/test-support.ts";
import { withSmokeServer } from "./smoke-server.ts";

afterAll(removeIsolatedEnvironment);

test("runs the check against a listening server, stops it and removes the folder", async () => {
  let folder = "";
  const reports: string[] = [];
  const code = await withSmokeServer(
    async (dataDir) => {
      folder = dataDir;
      const client = await connectProtocolClient(join(dataDir, "server.sock"));
      client.close();
      return 0;
    },
    { env: isolatedEnvironment(), report: (text) => reports.push(text) },
  );
  expect(code).toBe(0);
  expect(reports).toEqual([]);
  expect(folder).not.toBe("");
  expect(existsSync(folder)).toBe(false);
}, 30_000);

test("passes on the check's failure, and still stops the server and removes the folder", async () => {
  let folder = "";
  const code = await withSmokeServer(
    async (dataDir) => {
      folder = dataDir;
      return 3;
    },
    { env: isolatedEnvironment(), report: () => {} },
  );
  expect(code).toBe(3);
  expect(existsSync(folder)).toBe(false);
}, 30_000);

test("fails and prints the log when the server does not exit with code 0", async () => {
  const reports: string[] = [];
  const code = await withSmokeServer(
    async (dataDir) => {
      // The socket file is replaced, which makes the server exit with code 1.
      rmSync(join(dataDir, "server.sock"));
      writeFileSync(join(dataDir, "server.sock"), "");
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return 0;
    },
    { env: isolatedEnvironment(), report: (text) => reports.push(text) },
  );
  expect(code).toBe(1);
  expect(reports.join("")).toMatch(/The server exited with code 1/);
  expect(reports.join("")).toMatch(/Listening on /);
}, 30_000);
