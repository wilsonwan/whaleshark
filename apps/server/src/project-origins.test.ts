import { expect, test } from "vite-plus/test";
import type { RunGit } from "./git-run.ts";
import { readOrigins, readRemoteName } from "./project-origins.ts";
import { TestClock } from "./test-sessions.ts";

const listed = (...names: string[]) =>
  names
    .flatMap((name) =>
      ["fetch", "push"].map((way) => `${name}\thttps://${name}.test/api (${way})\n`),
    )
    .join("");

test.each([
  ["origin among several", listed("fork", "origin"), "origin"],
  ["the only one", listed("github"), "github"],
  ["none of several without origin", listed("fork", "github"), undefined],
  ["none where there is none", "", undefined],
])("the remote that tells which project it is: %s", async (_name, output, remote) => {
  const runGit = (async () => ({
    code: 0,
    stdout: Buffer.from(output),
    stderr: "",
  })) as unknown as RunGit;
  const folder = { path: "/srv/api" };
  const how = { runGit, clock: new TestClock() };
  expect(await readRemoteName(folder, how)).toBe(remote);
  const origins = await readOrigins([folder], how);
  expect(origins.get(folder)).toBe(remote === undefined ? null : `https://${remote}.test/api`);
});
