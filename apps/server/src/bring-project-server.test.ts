import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Params } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { git, initRepository, pathWith, realGit, testGitEnvironment } from "./git-test-support.ts";
import {
  connect,
  folder,
  home,
  refusal,
  root,
  start,
  useSessionServers,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const address = "https://git.example.com/acme/atlas.git";
const overSsh = "git@git.example.com:acme/atlas.git";

/** Notes each address that is cloned and gives a repository for the one in the file `works`. */
const gitProgram = (real: string) => `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const args = process.argv.slice(2);
if (!args.includes("clone")) process.exit(spawnSync(${JSON.stringify(real)}, args, { stdio: "inherit" }).status);
const [url, folder] = args.slice(-2);
fs.appendFileSync(process.env.HOME + "/clones", url + "\\n");
const works = process.env.HOME + "/works";
if (!fs.existsSync(works) || fs.readFileSync(works, "utf8") !== url) {
  process.stderr.write(url.startsWith("git@") ? "Permission denied (publickey).\\n" : "fatal: unable to access: Could not resolve host\\n");
  process.exit(128);
}
spawnSync(${JSON.stringify(real)}, ["init", "--quiet", folder]);
spawnSync(${JSON.stringify(real)}, ["-C", folder, "remote", "add", "origin", url]);
`;

async function server() {
  const env = testGitEnvironment(root);
  const bin = join(root, "git-bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), gitProgram(realGit(env)), { mode: 0o755 });
  await start("sessions", { ...env, PATH: pathWith(env, bin) });
  const client = await connect();
  await client.client.call("clones.subscribe", {});
  return { client, env };
}

const bring = (client: ProtocolClient, params: Params<"projects.bring">) =>
  client.client.call("projects.bring", params);

function repository(env: ReturnType<typeof testGitEnvironment>, path: string, origin?: string) {
  mkdirSync(path, { recursive: true });
  initRepository(env, path);
  if (origin) git(env, path, "remote", "add", "origin", origin);
  return path;
}

async function pathOf(client: ProtocolClient, brought: { project: string } | { clone: string }) {
  if (!("project" in brought)) throw new Error("It is cloned");
  const { entities } = await client.client.call("directory.subscribe", {});
  const project = entities.find((entity) => entity.id === brought.project);
  return project?.kind === "project" && "path" in project.data ? project.data : undefined;
}

async function ended(client: ProtocolClient, brought: { project: string } | { clone: string }) {
  if (!("clone" in brought)) throw new Error("It is not cloned");
  const event = await client.waitForEvent(
    (event) =>
      event.name === "clones.changed" &&
      event.data.clones.some(({ id, state }) => id === brought.clone && state !== "running"),
    15_000,
  );
  if (event.name !== "clones.changed") throw new Error("Missing clone");
  return event.data.clones.find(({ id }) => id === brought.clone)!;
}

test("a project that is here is given, and a clone in ~/projects becomes one with the default trust", async () => {
  const { client, env } = await server();
  const path = repository(env, join(home, "projects", "maps"), overSsh);
  const brought = await bring(client, { address });
  expect(await pathOf(client, brought)).toMatchObject({
    path,
    trust: "ask",
    sharedKey: "git.example.com/acme/atlas",
    address: overSsh,
  });
  expect(await bring(client, { address: overSsh })).toEqual(brought);
  expect(existsSync(join(home, "clones"))).toBe(false);
});

test("it looks where agents worked before and one level in it, and follows no link out", async () => {
  const { client, env } = await server();
  const work = join(folder, "work");
  const found = repository(env, join(work, "atlas"), address);
  const { project } = await client.client.call("projects.add", { path: work });
  expect(await pathOf(client, await bring(client, { address }))).toMatchObject({ path: found });

  const hidden = "https://git.example.com/acme/hidden.git";
  const outside = repository(env, join(root, "outside", "hidden"), hidden);
  symlinkSync(outside, join(work, "hidden"));
  symlinkSync(join(root, "outside"), join(work, "more"));
  repository(env, join(work, "one", "two"), hidden);
  repository(env, join(work, ".cache"), hidden);
  await client.client.call("projects.remove", { id: project.id });
  expect(await bring(client, { address: hidden })).toHaveProperty("clone");
});

test("without a folder it is cloned, the other way when the first does not work here", async () => {
  const { client, env } = await server();
  writeFileSync(join(home, "works"), overSsh);
  const [first, second] = await Promise.all([
    bring(client, { address }),
    bring(client, { address: overSsh }),
  ]);
  expect(second).toEqual(first);
  const done = await ended(client, first);
  expect(done, done.message ?? "").toMatchObject({ state: "done", name: "atlas", url: address });
  const path = join(home, "projects", "atlas");
  expect(git(env, path, "remote", "get-url", "origin").trim()).toBe(overSsh);
  expect(await bring(client, { address })).toEqual({ project: done.project });
});

test("when no way works, a refusal is told rather than that a host was out of reach", async () => {
  const { client } = await server();
  const failed = await ended(client, await bring(client, { address: overSsh }));
  expect(failed).toMatchObject({ state: "failed", code: "authentication_failed" });
});

test("a project without an address is taken only from a folder that is here", async () => {
  const { client, env } = await server();
  mkdirSync(join(home, "projects", "notes"), { recursive: true });
  repository(env, join(home, "projects", "atlas"), address);
  expect(await pathOf(client, await bring(client, { folder: "notes" }))).toMatchObject({
    path: join(home, "projects", "notes"),
    sharedKey: "folder:notes",
  });
  for (const name of ["atlas", "absent"])
    expect(await refusal(bring(client, { folder: name }))).toMatchObject({
      code: "not_found",
      message: expect.stringMatching(/no address to copy it from.*push.*Git host.*bring.*folder/i),
    });
});

test("an address from another computer is refused unless it is a plain HTTPS or SSH one", async () => {
  const { client } = await server();
  for (const bad of [
    "ext::sh -c touch% /tmp/x",
    "file:///etc",
    "/etc/passwd",
    "../atlas",
    "~/atlas",
    "-oProxyCommand=touch /tmp/x",
    "ssh://-oProxyCommand=x/atlas",
    "git@-oProxyCommand=x:atlas",
    "--upload-pack=x",
    "http://git.example.com/acme/atlas",
    "git://git.example.com/acme/atlas",
    "https://git.example.com/acme/atlas\n--upload-pack=x",
    "https://git.example.com/acme/at las",
    "fd::17/atlas",
  ])
    expect(await refusal(bring(client, { address: bad })), bad).toMatchObject({
      code: "invalid_url",
    });
  for (const bad of ["..", ".", "a/b", "-x", "a\nb", ""])
    expect(await refusal(bring(client, { folder: bad })), bad).toMatchObject({
      code: "invalid_params",
    });
  expect(existsSync(join(home, "clones"))).toBe(false);
});
