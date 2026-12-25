import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { FakeTools, sinkVariable } from "../fake-tool-scripts.ts";
import { commitAll, git, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import { startHub } from "../hub/test-hub-sshd.ts";
import { registerReachHooks, slow } from "../hub/test-reach-sshd.ts";
import { registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { entityData, known, root, startSession, timeline } from "../test-session-server.ts";
import { FakeSink } from "../tools/test-sink.ts";
import { lineOpens, linkTo, press, threeComputers, type Joined } from "./test-links-sshd.ts";

const remote = "ssh://git@example.test/repos/api.git";

/** A remote that both computers reach, and what Git needs to reach it. */
function sharedRemote() {
  const env = testGitEnvironment(root);
  const bare = join(root, "bare");
  git(env, root, "init", "-q", "--bare", bare);
  const transport = join(root, "transport");
  writeFileSync(
    transport,
    `#!/bin/sh\nfor last; do :; done\nexec "$(echo "$last" | cut -d' ' -f1)" "${bare}"\n`,
    { mode: 0o700 },
  );
  return { ...env, GIT_SSH_COMMAND: transport, GIT_SSH_VARIANT: "ssh" };
}

async function copyOn({ app, home }: Joined, env: Record<string, string>, remoteName: string) {
  const path = join(home, "api");
  mkdirSync(path);
  git(env, path, "clone", "-q", "-o", remoteName, remote, ".");
  const { project } = await app.client.call("projects.add", { path });
  await app.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  await expect
    .poll(async () => (await entityData(app, "project", project.id)).sharedKey, slow)
    .toBeDefined();
  return { path, project: project.id };
}

describe.skipIf(withoutSshd)("Work on a linked computer", { timeout: 90_000 }, () => {
  registerPhoneHooks();
  registerReachHooks();

  test("an agent starts a subagent on the other computer from the pushed branch, and hears its end", async () => {
    const env = sharedRemote();
    const work = join(root, "work");
    mkdirSync(work);
    initRepository(env, work);
    write(work, "one", "one");
    commitAll(env, work);
    git(env, work, "push", "-q", remote, "HEAD:refs/heads/main");
    git(env, join(root, "bare"), "symbolic-ref", "HEAD", "refs/heads/main");
    const sink = await FakeSink.open(join(root, "sink.sock"));
    onTestFinished(() => sink.close());

    await startHub();
    const { hub, lamp, desk } = await threeComputers({
      setup: "phones-agents",
      env: { ...env, [sinkVariable]: sink.path },
    });
    const [here, there] = [await copyOn(lamp, env, "origin"), await copyOn(desk, env, "github")];
    await press(lamp, hub, { uses: true });
    await press(desk, hub, { takes: true });
    await linkTo(lamp, desk, hub);
    await lineOpens(lamp, desk);

    git(env, here.path, "checkout", "-q", "-b", "feature");
    write(here.path, "two", "two");
    commitAll(env, here.path);
    const starter = await startSession(lamp.app, "fake", here.project);
    await lamp.app.client.call("sessions.send", { session: starter, text: "/echo ready" });
    const access = await sink.waitFor(() => sink.toolsMessages()[0], "the tools of the agent");
    const client = await new FakeTools(access).client();
    onTestFinished(() => client.close());
    const call = async (name: string, input: Record<string, unknown>) => {
      const { content, isError } = await client.callTool({ name, arguments: input });
      const [first] = content as { text: string }[];
      return isError ? first!.text : (JSON.parse(first!.text) as Record<string, unknown>);
    };
    const wanted = { computer: "Takes", text: "/echo Built there" };
    expect(await call("computer_list", {})).toMatchObject({
      computers: [{ computer: "Takes", reachable: true, projects: [{ project: here.project }] }],
    });
    expect(await call("subagent_start", wanted)).toContain("feature is not pushed");
    git(env, here.path, "push", "-q", "-u", "origin", "feature");
    write(here.path, "three", "three");
    commitAll(env, here.path);

    const started = await call("subagent_start", wanted);
    expect(started).toMatchObject({
      sent: true,
      computer: "Takes",
      missing: expect.stringContaining("1 commit not pushed"),
    });
    const { id } = (started as { session: { id: string } }).session;
    const { sessionFolder } = await desk.app.client.call("sessions.worktree", { session: id });
    expect(git(env, sessionFolder, "ls-files").trim().split("\n")).toEqual(["one", "two"]);
    expect(await entityData(desk.app, "session", id)).toMatchObject({
      project: there.project,
      startedBy: `away-from:${lamp.computer}:${starter}`,
    });
    await expect
      .poll(async () => JSON.stringify(known(await timeline(lamp.app, starter))), slow)
      .toContain("Built there");

    const modeThere = async () => (await entityData(desk.app, "session", id)).mode;
    expect(await modeThere()).not.toBe("ask");
    await lamp.app.client.call("sessions.setMode", { session: starter, mode: "ask" });
    await expect.poll(modeThere, slow).toBe("ask");

    const anywhere = { computer: "any", text: "/echo Built anywhere" };
    expect(await call("session_start", anywhere)).toContain("did not let this computer choose");
    await press(lamp, hub, { shares: true, turn: "never" });
    expect(await call("session_start", anywhere)).toMatchObject({ sent: true, computer: "Takes" });
    await press(desk, hub, { turn: "never" });
    expect(await call("session_start", anywhere)).toContain("Takes is never chosen by itself");
  });
});
