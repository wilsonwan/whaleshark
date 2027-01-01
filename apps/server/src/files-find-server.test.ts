import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { privateFileServer } from "./files-private-test-support.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import { privateRoot } from "./private-folders.ts";
import {
  addProject,
  connect,
  dataDir,
  folder,
  refusal,
  root,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

type Target = { project: string } | { session: string };

const find = (client: ProtocolClient, target: Target, query = "") =>
  client.client.call("files.find", { target, query });

describe("files.find in a private folder", () => {
  useSessionServers();

  test("finds files in a project made with just a name, starting empty", async () => {
    const server = await privateFileServer();
    const agent = { agent: "test", model: null, thinkingLevel: null };
    const { mission } = await server.call("missions.create", {
      title: "The garden",
      icon: "",
      coordinator: agent,
      worker: agent,
    });
    const project = mission.folders[0]!;
    const targets = [{ project }, { session: mission.session! }];
    for (const target of targets) {
      expect((await server.call("files.list", { target })).entries).toEqual([]);
      expect(await server.call("files.find", { target, query: "plan" })).toEqual({
        paths: [],
        complete: true,
      });
    }
    const path = join(privateRoot(dataDir), project);
    for (let i = 0; i < 51; i++) write(path, "shop" + i, "x");
    write(path, "shops/Shop/front.txt", "x");
    const target = { project };
    const plain = await server.call("files.find", { target, query: "shop", refresh: true });
    expect(plain.paths).toHaveLength(50);
    expect(plain).not.toHaveProperty("folders");
    expect(await server.call("files.find", { target, query: "SHOP", folders: true })).toEqual({
      ...plain,
      folders: ["shops", "shops/Shop"],
    });
    write(path, "docs/plan.md", "Friday");
    for (const target of targets) {
      expect(await server.call("files.find", { target, query: "plan", refresh: true })).toEqual({
        paths: ["docs/plan.md"],
        complete: true,
      });
    }
  });
});

describe("files.find on the server", () => {
  useSessionServers("all");

  beforeAll(async () => {
    await start("sessions", { GIT_CONFIG_NOSYSTEM: "1" });
  });

  test("finds a new untracked file and nothing ignored, for a project and for its session, and refuses a target with both or neither", async () => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    write(folder, ".gitignore", "build/\n");
    write(folder, "build/app.js", "x");
    write(folder, "src/app.ts", "a");
    commitAll(env, folder);
    write(folder, "src/new-app.ts", "n");
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    const expected = { paths: ["src/app.ts", "src/new-app.ts"], complete: true };
    expect(await find(client, { project }, "app")).toEqual(expected);
    expect(await find(client, { session }, "app")).toEqual(expected);
    for (const target of [{ project, session }, {}]) {
      expect((await refusal(find(client, target as Target))).code).toBe(errorCode.invalidParams);
    }
  });

  test("enters no link to a folder outside, and returns names with a space or a right-to-left override as they are", async () => {
    const outside = join(root, "outside");
    const plain = join(root, "plain");
    mkdirSync(outside);
    mkdirSync(plain);
    writeFileSync(join(outside, "secret.txt"), "s");
    symlinkSync(outside, join(plain, "linked"));
    write(plain, "my notes.md", "n");
    write(plain, "invoice‮gpj.exe", "x");
    const client = await connect();
    const project = (await client.client.call("projects.add", { path: plain })).project.id;
    expect((await find(client, { project })).paths).toEqual(["my notes.md", "invoice‮gpj.exe"]);
  });

  test("says which files names mean, as a part of a path, a path and a full path", async () => {
    const named = join(root, "named");
    mkdirSync(named);
    write(named, "src/pay/client.ts", "c");
    const client = await connect();
    const project = (await client.client.call("projects.add", { path: named })).project.id;
    const names = ["client.ts", join(named, "src/pay/client.ts"), "missing.ts"];
    expect(await client.client.call("files.locate", { target: { project }, names })).toEqual({
      paths: ["src/pay/client.ts", "src/pay/client.ts", null],
    });
  });
});
