import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Params } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import {
  commitAll,
  git,
  initRepository,
  pathWith,
  realGit,
  testGitEnvironment,
  write,
} from "./git-test-support.ts";
import {
  connect,
  dataDir,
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

const token = "ghp_ExampleOnlyFakeCredentialForTesting";
const privateUrl = "https://github.com/acme/private.git";
const publicUrl = "https://github.com/acme/widget.git";
const sshUrl = "git@github.com:acme/private.git";
const flag = (name: string, text = "") => writeFileSync(join(home, name), text);

/** Asks the real Git for the sign-in it would use, and clones a local repository in place of GitHub's. */
const gitProgram = (real: string) => `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const args = process.argv.slice(2);
const at = args.indexOf("clone");
if (at < 0) process.exit(spawnSync(${JSON.stringify(real)}, args, { stdio: "inherit" }).status);
const [url, folder] = args.slice(-2);
fs.appendFileSync(process.env.HOME + "/clones", url + "\\n");
function credential(action, input) {
  return spawnSync(${JSON.stringify(real)}, [...args.slice(0, at), "credential", action], { input, encoding: "utf8" }).stdout;
}
const asked = "protocol=https\\nhost=github.com\\n";
const given = url === ${JSON.stringify(privateUrl)} ? credential("fill", asked + "\\n") : "";
const allowed = url === ${JSON.stringify(publicUrl)} || given.includes("password=")
  || (url === ${JSON.stringify(sshUrl)} && fs.existsSync(process.env.HOME + "/ssh-works"));
if (!allowed) {
  process.stderr.write(url.startsWith("git@") ? "Permission denied (publickey).\\n" : "fatal: could not read Username for 'https://github.com': terminal prompts disabled\\n");
  process.exit(128);
}
if (given) credential("approve", given + "\\n");
fs.writeFileSync(process.env.HOME + "/password", /password=(.*)/.exec(given)?.[1] ?? "");
const env = { ...process.env, GIT_ALLOW_PROTOCOL: "file" };
spawnSync(${JSON.stringify(real)}, ["clone", "--quiet", ${JSON.stringify(join(root, "work"))}, folder], { env });
spawnSync(${JSON.stringify(real)}, ["-C", folder, "remote", "set-url", "origin", url]);
`;

const ghProgram = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2).join(" ");
const file = (name) => process.env.HOME + "/" + name;
const signedIn = fs.existsSync(file("signed-in"));
if (args.startsWith("api ") && fs.existsSync(file("limited"))) {
  fs.appendFileSync(file("requests"), "api\\n");
  console.log("HTTP/2 429 Too Many Requests\\r\\nX-RateLimit-Remaining: 0\\r\\n\\r\\n{}");
  process.exitCode = 1;
}
else if (args === "--version") console.log("gh version 2.45.0");
else if (args === "config get git_protocol --host github.com")
  console.log(fs.existsSync(file("over-ssh")) ? "ssh" : "https");
else if (args === "auth git-credential get" && signedIn)
  console.log("protocol=https\\nhost=github.com\\nusername=ada\\npassword=${token}");
else if (args.startsWith("api user ") && signedIn) console.log('{"login":"ada"}');
else process.exitCode = args.startsWith("api") ? 4 : 1;
`;

function environment({ tool = true } = {}) {
  const env = testGitEnvironment(root, `[credential]\n\thelper = store\n`);
  const work = join(root, "work");
  initRepository(env, work);
  write(work, "one", "one");
  commitAll(env, work);
  const bin = join(home, "it's bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), gitProgram(realGit(env)), { mode: 0o755 });
  if (tool) writeFileSync(join(bin, "gh"), ghProgram, { mode: 0o755 });
  return { ...env, PATH: pathWith(tool ? env : { ...env, PATH: "/nowhere" }, bin) };
}

async function server(env: Record<string, string>) {
  const running = await start("sessions", env);
  const client = await connect();
  await client.client.call("clones.subscribe", {});
  return { client, running };
}

async function clone(client: ProtocolClient, params: Params<"projects.clone">) {
  const { clone: id } = await client.client.call("projects.clone", params);
  const event = await client.waitForEvent(
    (event) =>
      event.name === "clones.changed" &&
      event.data.clones.some((item) => item.id === id && item.state !== "running"),
    15_000,
  );
  if (event.name !== "clones.changed") throw new Error("Missing clone");
  return event.data.clones.find((item) => item.id === id)!;
}

const tried = () => readFileSync(join(home, "clones"), "utf8").trimEnd().split("\n");
const origin = (env: Record<string, string>, path: string) =>
  git(env, path, "remote", "get-url", "origin").trim();
function everyFile(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
    .join("\n");
}

test("a private repository is cloned with the sign-in of GitHub's tool, which nothing keeps", async () => {
  const env = environment();
  flag("signed-in");
  const settings = readFileSync(join(home, ".gitconfig"), "utf8");
  const { client, running } = await server(env);
  const done = await clone(client, { url: privateUrl });
  const path = join(home, "projects", "private");
  expect(done, done.message ?? "").toMatchObject({
    state: "done",
    name: "private",
    parent: join(home, "projects"),
  });
  expect(readFileSync(join(home, "password"), "utf8")).toBe(token);
  rmSync(join(home, "password"));
  rmSync(join(home, "it's bin"), { recursive: true });
  expect(readFileSync(join(home, ".gitconfig"), "utf8")).toBe(settings);
  expect(origin(env, path)).toBe(privateUrl);
  expect(readFileSync(join(path, ".git/config"), "utf8")).not.toContain("credential");
  for (const text of [everyFile(home), everyFile(dataDir), running.stderr()])
    expect(text).not.toContain(token);
  expect(JSON.stringify(client.events)).not.toContain(token);
});

test("a GitHub API limit leaves local clone credentials available and explains a refusal", async () => {
  const { client } = await server(environment());
  flag("signed-in");
  flag("limited");
  const limit = await refusal(client.client.call("forge.account", { forge: "github" }));
  expect(limit.code).toBe("forge_rate_limited");
  expect.soft(await clone(client, { url: privateUrl })).toMatchObject({ state: "done" });
  expect(await clone(client, { url: "https://github.com/acme/other.git" })).toMatchObject({
    state: "failed",
    code: "failed",
    message: limit.message,
  });
  expect(readFileSync(join(home, "requests"), "utf8")).toBe("api\n");
});

test("a free name follows a taken one, also for a clone that still runs and a folder of one's own", async () => {
  const { client } = await server(environment());
  for (const name of ["widget", "widget-2", "widget-3"])
    expect(await clone(client, { url: publicUrl, parent: folder })).toMatchObject({
      state: "done",
      name,
    });
  mkdirSync(join(folder, "widget-4"));
  const both = await Promise.all([
    client.client.call("projects.clone", { url: publicUrl, parent: folder }),
    client.client.call("projects.clone", { url: publicUrl, parent: folder }),
  ]);
  await vi.waitFor(async () => {
    const { clones } = await client.client.call("clones.subscribe", {});
    const names = both.map(({ clone }) => clones.find(({ id }) => id === clone));
    expect(names.map((item) => item?.state)).toEqual(["done", "done"]);
    expect(new Set(names.map((item) => item?.name))).toEqual(new Set(["widget-5", "widget-6"]));
  }, 15_000);
  const named = client.client.call("projects.clone", {
    url: publicUrl,
    parent: folder,
    name: "widget",
  });
  expect((await refusal(named)).code).toBe("already_exists");
});

test("a public repository is cloned without a sign-in and without GitHub's tool", async () => {
  const { client } = await server(environment({ tool: false }));
  expect(await clone(client, { url: publicUrl })).toMatchObject({ state: "done" });
  expect(tried()).toEqual([publicUrl]);
});

test("SSH is used where the person set GitHub's tool to it, and HTTPS when SSH is refused", async () => {
  const env = environment();
  flag("over-ssh");
  flag("ssh-works");
  flag("signed-in");
  const { client } = await server(env);
  const over = await clone(client, { url: privateUrl });
  expect(over).toMatchObject({ state: "done", url: privateUrl });
  expect(origin(env, join(over.parent, over.name))).toBe(sshUrl);
  rmSync(join(home, "ssh-works"));
  rmSync(join(home, "clones"));
  const refused = await clone(client, { url: privateUrl });
  expect(refused).toMatchObject({ state: "done" });
  expect(tried()).toEqual([sshUrl, privateUrl]);
  expect(origin(env, join(refused.parent, refused.name))).toBe(privateUrl);
});

test("a refusal says whether a sign-in could help", async () => {
  const { client } = await server(environment());
  expect(await clone(client, { url: privateUrl })).toMatchObject({
    state: "failed",
    code: "authentication_failed",
    message: expect.stringContaining("sign in to GitHub"),
  });
  flag("signed-in");
  const other = "https://github.com/acme/other.git";
  expect(await clone(client, { url: other })).toMatchObject({
    state: "failed",
    code: "not_found",
    message: "There is no such repository on GitHub, or ada may not see it.",
  });
  expect(await clone(client, { url: sshUrl })).toMatchObject({
    state: "failed",
    code: "authentication_failed",
    message: expect.stringContaining("SSH key"),
  });
});

test("the projects that are clones from GitHub are named, by their own remotes only", async () => {
  const env = environment();
  const { client } = await server(env);
  const add = async (name: string, remotes: Record<string, string>) => {
    const path = join(folder, name);
    initRepository(env, path);
    for (const [remote, url] of Object.entries(remotes))
      git(env, path, "remote", "add", remote, url);
    return (await client.client.call("projects.add", { path })).project.id;
  };
  const fork = await add("fork", {
    upstream: "https://github.com/acme/widget",
    origin: "git@github.com:Ada/Widget.git",
  });
  const only = await add("only", { hub: "https://github.com/acme/tides.git" });
  await add("several", { a: "https://github.com/acme/a", b: "https://github.com/acme/b" });
  await add("elsewhere", { origin: "https://example.org/acme/widget" });
  mkdirSync(join(folder, "only", "inside"));
  await client.client.call("projects.add", { path: join(folder, "only", "inside") });
  const { projects } = await client.client.call("projects.repositories", {});
  expect(projects.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
    { project: only, owner: "acme", name: "tides" },
    { project: fork, owner: "Ada", name: "Widget" },
  ]);
});
