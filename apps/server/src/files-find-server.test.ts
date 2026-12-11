import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  commitAll,
  initRepository,
  pathWith,
  testGitEnvironment,
  write,
  writeGitWrapper,
} from "./git-test-support.ts";
import {
  addProject,
  connect,
  folder,
  refusal,
  root,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 300_000 });

useSessionServers();

const serverEnvironment = { GIT_CONFIG_NOSYSTEM: "1" };

type Target = { project: string } | { session: string };

const find = (client: ProtocolClient, target: Target, query = "") =>
  client.client.call("files.find", { target, query });

async function projectAt(client: ProtocolClient, path: string): Promise<string> {
  return (await client.client.call("projects.add", { path })).project.id;
}

describe("files.find on the server", () => {
  test("finds a new untracked file and nothing ignored, for a project and for its session", async () => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    write(folder, ".gitignore", "build/\n");
    write(folder, "build/app.js", "x");
    write(folder, "src/app.ts", "a");
    commitAll(env, folder);
    write(folder, "src/new-app.ts", "n");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    const expected = { paths: ["src/app.ts", "src/new-app.ts"], complete: true };
    expect(await find(client, { project }, "app")).toEqual(expected);
    expect(await find(client, { session }, "app")).toEqual(expected);
  });

  test("lists nothing inside node_modules or a folder named .GIT outside a Git work tree", async () => {
    write(folder, "index.ts", "i");
    write(folder, "node_modules/left-pad/index.ts", "x");
    write(folder, "src/.GIT/index.ts", "x");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect(await find(client, { project }, "index")).toEqual({
      paths: ["index.ts"],
      complete: true,
    });
  });

  test("puts README.md first for rdme", async () => {
    write(folder, "README.md", "r");
    write(folder, "docs/readme-old/notes.txt", "n");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect((await find(client, { project }, "rdme")).paths).toEqual([
      "README.md",
      "docs/readme-old/notes.txt",
    ]);
  });

  test("enters no link to a folder outside, and returns names with a space or a right-to-left override as they are", async () => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "s");
    symlinkSync(outside, join(folder, "linked"));
    write(folder, "my notes.md", "n");
    write(folder, "invoice‮gpj.exe", "x");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect((await find(client, { project })).paths).toEqual(["my notes.md", "invoice‮gpj.exe"]);
  });

  test("answers not_found once the project's folder was removed, with no path", async () => {
    write(folder, "a.txt", "a");
    const server = await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    rmSync(folder, { recursive: true });
    expect(await refusal(find(client, { project }))).toEqual({
      code: errorCode.notFound,
      message: "The working folder no longer exists.",
    });
    const lines = server
      .stderr()
      .split("\n")
      .filter((line) => line.includes("files.find"));
    expect(lines.filter((line) => line.includes(folder))).toEqual([]);
  });

  test("refuses a target with both a session and a project, or neither", async () => {
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    for (const target of [{ project, session }, {}]) {
      expect((await refusal(find(client, target as Target))).code).toBe(errorCode.invalidParams);
    }
  });

  test("lists without Git when Git fails or is missing, logs one line each, and logs no query or path", async () => {
    const env = testGitEnvironment(root);
    const failing = join(root, "failing-bin");
    writeGitWrapper(failing, env, 'case "$*" in *ls-files*) exit 3;; esac');
    initRepository(env, folder);
    write(folder, "secret-name.txt", "s");
    const server = await start("sessions", {
      ...serverEnvironment,
      PATH: pathWith(env, failing),
    });
    const client = await connect();
    const project = await addProject(client);
    expect(await find(client, { project }, "secret-query")).toEqual({ paths: [], complete: true });
    expect((await find(client, { project }, "secret")).paths).toEqual(["secret-name.txt"]);
    const lines = server
      .stderr()
      .split("\n")
      .filter((line) => line.includes("files.find"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(`files\\.find on project "${project}" listed the folder without Git: git_failed$`),
    );
    expect(server.stderr()).not.toContain("secret-query");
    expect(server.stderr()).not.toContain("secret-name");
  });

  test("lists without Git when the server's PATH has no Git", async () => {
    const empty = join(root, "empty-bin");
    mkdirSync(empty);
    write(folder, "a.txt", "a");
    const server = await start("sessions", { ...serverEnvironment, PATH: empty });
    const client = await connect();
    const project = await addProject(client);
    expect(await find(client, { project })).toEqual({ paths: ["a.txt"], complete: true });
    expect(server.stderr()).toMatch(/listed the folder without Git: git_unavailable$/m);
  });

  test("gives 50 of a folder of 250,000 files, not complete, within 10 seconds", async () => {
    for (let group = 0; group < 250; group++) {
      const dir = join(folder, `g${group}`);
      mkdirSync(dir);
      for (let index = 0; index < 1000; index++) writeFileSync(join(dir, `f${index}`), "");
    }
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    const started = performance.now();
    const found = await find(client, { project }, "f");
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(found.paths).toHaveLength(50);
    expect(found.complete).toBe(false);
  });

  test("stops at 32 MiB of paths 4,000 characters long, in a Git work tree and outside one", async () => {
    const env = testGitEnvironment(root);
    const parts = Array.from({ length: 15 }, (_, index) => `${index}`.padStart(250, "d"));
    const nameLength = 4000 - parts.join("/").length - 1;
    const deepFiles = (base: string) =>
      execFileSync(process.execPath, [
        "-e",
        `const fs = require("node:fs");
        const [base, parts, count, length] = process.argv.slice(1);
        fs.mkdirSync(base, { recursive: true });
        process.chdir(base);
        for (const part of JSON.parse(parts)) {
          fs.mkdirSync(part);
          process.chdir(part);
        }
        for (let index = 0; index < Number(count); index++) {
          fs.writeFileSync(String(index).padStart(Number(length), "f"), "");
        }`,
        base,
        JSON.stringify(parts),
        "20000",
        String(nameLength),
      ]);
    const plain = join(root, "plain");
    const tracked = join(root, "tracked");
    try {
      deepFiles(plain);
      initRepository(env, tracked);
      deepFiles(tracked);
      await start("sessions", serverEnvironment);
      const client = await connect();
      for (const base of [plain, tracked]) {
        const found = await find(client, { project: await projectAt(client, base) }, "f");
        expect(found.paths).toHaveLength(50);
        expect(found.paths.every((path) => path.length === 4000)).toBe(true);
        expect(found.complete).toBe(false);
      }
    } finally {
      execFileSync("rm", ["-rf", plain, tracked]);
    }
  });
});
