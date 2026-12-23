import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, test } from "vite-plus/test";
import { platformFor } from "../platform";
import type { Spawn } from "../ssh/run-limited";
import { listKey, showVersion } from "./windows-list";

const platform = platformFor("win32");
const env = { SystemRoot: "C:\\Windows" };

function registry(values: Record<string, string> | undefined) {
  const added: string[][] = [];
  const spawn = ((_program: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: null,
      exitCode: null,
      signalCode: null,
      kill: () => true,
    });
    const [action, key, , name = ""] = args;
    const value = key === listKey ? values?.[name] : undefined;
    if (action === "add") added.push(args);
    else if (value !== undefined)
      child.stdout.write(`\r\n${listKey}\r\n    ${name}    REG_SZ    ${value}\r\n\r\n`);
    child.stdout.end();
    setImmediate(() => child.emit("close", action === "query" && value === undefined ? 1 : 0));
    return child;
  }) as unknown as Spawn;
  return { added, spawn };
}

test("Windows' list of apps gets the version that runs", async () => {
  const { added, spawn } = registry({ DisplayVersion: "1.2.2", DisplayName: "Whaleshark 1.2.2" });
  await showVersion("1.2.3", { env, platform, spawn });
  expect(added.map((args) => [args[3], args[7]])).toEqual([
    ["DisplayVersion", "1.2.3"],
    ["DisplayName", "Whaleshark 1.2.3"],
  ]);
});

test("a list that is right, and an app that is not in it, are left alone", async () => {
  for (const values of [{ DisplayVersion: "1.2.3", DisplayName: "Whaleshark 1.2.3" }, undefined]) {
    const { added, spawn } = registry(values);
    await showVersion("1.2.3", { env, platform, spawn });
    expect(added).toEqual([]);
  }
});
