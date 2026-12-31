import { createHash } from "node:crypto";
import { duplexPair } from "node:stream";
import type { Socket } from "node:net";
import { expect, test } from "vite-plus/test";
import { standIn } from "../../../packages/local-server/src/test-system.ts";
import { acquireLock, lockName } from "./lock.ts";
import { exitCode } from "./exit.ts";

const folder = "C:\\Users\\私\\Data";

test("five Windows starts contend for one lock, even through aliases, until the owner is lost", async () => {
  const { system, listeners, records } = standIn();
  const names = [
    folder,
    "c:/users/私/data",
    folder.toUpperCase(),
    "\\\\?\\" + folder,
    folder + "\\",
  ];
  const results = await Promise.allSettled(
    names.map((path) => acquireLock(undefined, path, system)),
  );
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  for (const result of results) {
    if (result.status === "rejected")
      expect(result.reason).toMatchObject({
        exitCode: exitCode.locked,
        message: expect.stringContaining("Another server"),
      });
  }
  const digest = createHash("sha256").update("c:\\users\\私\\data", "utf8").digest("hex");
  const name = "\\\\.\\pipe\\whaleshark-lock-" + digest;
  expect([...listeners.keys()]).toEqual([name]);
  const connection = duplexPair()[0] as Socket;
  listeners.get(name)!(connection);
  expect(connection.destroyed).toBe(true);
  const other = await acquireLock(undefined, folder + "2", system);
  expect(listeners.size).toBe(2);
  listeners.delete(name);
  const restarted = await acquireLock(undefined, folder, system);
  restarted.close();
  other.close();
  expect(listeners.size).toBe(0);
  expect(records.size).toBe(0);
});

test("a Windows lock failure reports an unusable folder with the reason", async () => {
  const { system } = standIn();
  system.listen = async () => {
    throw Object.assign(new Error("permission denied"), { code: "EACCES" });
  };
  await expect(acquireLock(undefined, folder, system)).rejects.toMatchObject({
    exitCode: exitCode.unusable,
    message: expect.stringContaining("permission denied"),
  });
});

test("Unix lock names still include the numeric user id and real folder", () => {
  const digest = createHash("sha256").update("123\0/data").digest("hex");
  expect(lockName(123, "/data")).toBe("\0whaleshark-server/123/" + digest);
});
