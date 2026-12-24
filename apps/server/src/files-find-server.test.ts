import { errorCode } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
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

vi.setConfig({ testTimeout: 60_000 });

type Target = { project: string } | { session: string };

const find = (client: ProtocolClient, target: Target, query = "") =>
  client.client.call("files.find", { target, query });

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
});
