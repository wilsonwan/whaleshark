import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { expect, test, vi } from "vite-plus/test";
import { answer } from "./record/ask/command.ts";
import { explainServers } from "./test-record.ts";
import {
  connect,
  refusal,
  root,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const checkout = fileURLToPath(new URL("../../../", import.meta.url));

function keptIn(name: string): string {
  const folder = join(root, name);
  vi.stubEnv("WHALESHARK_FAILED_RECORDS", folder);
  return folder;
}

test("explains what failed and what was still going, and keeps the whole record", async () => {
  const folder = keptIn("kept");
  const from = Date.now();
  const server = await start();
  const client = await connect();
  const session = await startSession(client);
  await turn(client, session, "fail");
  await refusal(client.client.call("projects.add", { path: "/nowhere" }));
  await client.client.call("sessions.send", { session, text: "slow" });

  const running = await explainServers({ name: "still running", from });
  expect(running).toMatch(/Did not end by itself:\n {4}turn of the test agent +began at /);

  await stop(server);
  const told = await explainServers({ name: "a/b: é > c", from });
  const lines = told!.split("\n");
  expect(lines[0]).toBe("The server's record of it:");
  expect(told).toMatch(/once +turn of the test agent +agent_failed +[0-9a-f]{16}/);
  expect(told).toMatch(/once +call projects.add +not_found +[0-9a-f]{16}/);
  expect(told).toMatch(/Did not end by itself:\n {4}turn of the test agent +began at /);

  const kept = resolve(checkout, /--data-dir (\S+)$/.exec(told!)![1]!);
  expect(kept.startsWith(join(folder, "a-b-c-"))).toBe(true);
  const id = /agent_failed +(\w+)/.exec(told!)![1]!;
  expect(answer(["show", id, "--data-dir", kept])).toMatchObject({
    code: 0,
    out: expect.stringContaining("FAILED: agent_failed"),
  });
  vi.unstubAllEnvs();
});

test("tells only of the servers that ran since the failed test began", async () => {
  const folder = keptIn("kept");
  const server = await start();
  await stop(server);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(await explainServers({ name: "later", from: Date.now() })).toBeUndefined();
  expect(existsSync(folder)).toBe(false);
  expect(await explainServers({ name: "same", from: 0 })).toContain("--data-dir");
  vi.unstubAllEnvs();
});

test("a failed test shows the record beside its error, and a passed one keeps nothing", async () => {
  const folder = join(root, "kept");
  symlinkSync(join(checkout, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  const source = (file: string) => JSON.stringify(join(import.meta.dirname, file));
  writeFileSync(
    join(root, "vite.config.ts"),
    `import { defineConfig } from "vite-plus";
export default defineConfig({
  test: { include: ["tests/*.test.ts"], setupFiles: [${source("test-record-setup.ts")}] },
});`,
  );
  writeFileSync(
    join(root, "tests/some.test.ts"),
    `import { expect, test } from "vite-plus/test";
import { connect, refusal, start, useSessionServers } from ${source("test-session-server.ts")};
useSessionServers();
const refuse = async () => {
  await start();
  const { client } = await connect();
  return refusal(client.call("projects.add", { path: "/nowhere" }));
};
test("passes", async () => void (await refuse()));
test("fails", async () => expect((await refuse()).code).toBe("wrong"));
`,
  );
  const output = await new Promise<string>((resolve) => {
    execFile(
      process.execPath,
      [join(checkout, "node_modules/vite-plus/bin/vp"), "test", "run"],
      { cwd: root, env: { ...process.env, WHALESHARK_FAILED_RECORDS: folder } },
      (_error, stdout, stderr) => resolve(stripVTControlCharacters(stdout + stderr)),
    );
  });
  expect(output).toMatch(
    /AssertionError: [^\n]+\n\nThe server's record of it:\n {2}Failed:\n {4}once {2}call projects.add /,
  );
  expect(output).toContain("1 failed | 1 passed");
  expect(existsSync(folder) && readdirSync(folder)).toEqual([
    expect.stringMatching(/^some\.test\.ts-fails-/),
  ]);
});
