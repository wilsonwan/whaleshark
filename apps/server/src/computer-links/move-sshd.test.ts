import {
  chmodSync,
  readlinkSync,
  existsSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test, expect } from "vite-plus/test";
import { commitAll, git, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import { startHub } from "../hub/test-hub-sshd.ts";
import { registerReachHooks, slow } from "../hub/test-reach-sshd.ts";
import { registerPhoneHooks, withoutSshd } from "../phones/test-phones-sshd.ts";
import { root, stop, timeline, turn } from "../test-session-server.ts";
import { addMoveFamily, seedMoveSession, checkMoveFamily } from "../test-move-family.ts";
import { lineOpens, linkTo, press, threeComputers, type Joined } from "./test-links-sshd.ts";

async function add(machine: Joined, path: string) {
  const { project } = await machine.app.client.call("projects.add", { path });
  await machine.app.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  return project.id;
}

async function restart(machine: Joined) {
  await stop(machine.server);
  Object.assign(machine, await machine.launch());
}

async function startMove(from: Joined, to: Joined, session: string, project: string, cut = false) {
  const look = await from.app.client.call("sessions.inspectMove", { session });
  if (look.state !== "ready") throw new Error(JSON.stringify(look));
  const offer = await to.app.client.call("sessions.expectMove", {
    session,
    project,
    computer: from.computer,
    bytes: look.bytes,
    code: true,
    wanted: { agent: "fake", mode: "ask", model: null, thinkingLevel: null },
  });
  if (offer.state !== "ready") throw new Error(JSON.stringify(offer));
  if (cut) write(to.home, "cut");
  await from.app.client.call("sessions.startMove", {
    session,
    computer: to.computer,
    ticket: offer.ticket,
    compareHistory: true,
    code: true,
  });
}

describe.skipIf(withoutSshd)("Move over SSH", { timeout: 90000 }, () => {
  registerPhoneHooks();
  registerReachHooks();
  test.each(["move", "return", "cut after finish", "different repository", "restart"])(
    "%s",
    async (scenario) => {
      const env = testGitEnvironment(root);
      await startHub();
      const { lamp, desk, hub } = await threeComputers({ setup: "phones-move", env });
      const here = join(lamp.home, "api");
      const there = join(desk.home, "api");
      initRepository(env, here);
      write(here, "one", "original\n");
      write(here, "delete", "gone");
      write(here, ".gitignore", ".env\n");
      commitAll(env, here);
      if (scenario === "different repository") {
        initRepository(env, there);
        write(there, "other", "unrelated");
        commitAll(env, there);
      } else git(env, root, "clone", "-q", here, there);
      git(env, here, "checkout", "-qb", "topic");
      write(here, "run", "executable");
      commitAll(env, here, "local only");
      chmodSync(join(here, "run"), 0o755);
      write(here, "one", "staged\n");
      git(env, here, "add", "one");
      write(here, "one", "working\n");
      unlinkSync(join(here, "delete"));
      write(here, "new", "new file");
      symlinkSync("one", join(here, "link"));
      write(here, ".env", "ignored");
      const snapshot = (path: string) =>
        [
          ["branch", "--show-current"],
          ["rev-list", "HEAD"],
          ["diff", "--cached"],
          ["diff"],
          ["status", "--porcelain"],
        ].map((args) => git(env, path, ...args));
      const before = snapshot(here);
      const project = await add(lamp, here);
      const target = await add(desk, there);
      await stop(lamp.server);
      const db = new DatabaseSync(join(lamp.data, "server.db"), { timeout: 5000 });
      const session = "first";
      const seed = () => {
        try {
          seedMoveSession(db, project);
          return addMoveFamily({ db, dataDir: lamp.data }, project);
        } finally {
          db.close();
        }
      };
      const { png } = seed();
      Object.assign(lamp, await lamp.launch());
      await press(lamp, hub, { uses: true });
      await press(desk, hub, { takes: true });
      await linkTo(lamp, desk, hub);
      await lineOpens(lamp, desk);
      await startMove(lamp, desk, session, target, scenario === "cut after finish");
      if (scenario === "cut after finish") {
        await desk.server.waitForLog(/Committed before replying/);
        desk.server.child.kill("SIGKILL");
        await desk.server.exited;
        Object.assign(desk, await desk.launch());
      }
      const source = async () =>
        (await lamp.app.client.call("sessions.get", { sessions: [session] })).sessions[0]!.data;
      await expect
        .poll(async () => (await source()).move, slow)
        .toMatchObject({ step: expect.stringMatching(/done|failed/) });
      expect(snapshot(here)).toEqual(before);
      expect(readFileSync(join(here, ".env"), "utf8")).toBe("ignored");
      if (scenario === "different repository") {
        expect((await lamp.app.client.call("sessions.queue", { session })).entries).toHaveLength(1);
        expect(await source()).toMatchObject({
          archivedAt: null,
          move: {
            step: "failed",
            message: "The two projects have no commit in common. Choose another folder.",
          },
        });
        return;
      }
      if (scenario === "restart") await Promise.all([restart(lamp), restart(desk)]);
      expect((await lamp.app.client.call("sessions.queue", { session })).entries).toEqual([]);
      const old = await source();
      expect(old.move).toMatchObject({ step: "done" });
      if (old.move?.step !== "done") throw new Error();
      const id = old.move.session;
      expect(old.archivedAt).toBeTypeOf("number");
      expect((await timeline(lamp.app, session)).at(-1)).toMatchObject({
        kind: "session-move",
        direction: "to",
        session: id,
      });
      expect((await timeline(desk.app, id)).at(-1)).toMatchObject({
        kind: "session-move",
        direction: "from",
        session,
      });
      const { sessionFolder } = await desk.app.client.call("sessions.worktree", { session: id });
      expect(sessionFolder).not.toBe(there);
      expect(snapshot(sessionFolder)).toEqual(before);
      expect(readlinkSync(join(sessionFolder, "link"))).toBe("one");
      expect(existsSync(join(sessionFolder, ".env"))).toBe(false);
      expect(readFileSync(join(sessionFolder, "new"), "utf8")).toBe("new file");
      const received = new DatabaseSync(join(desk.data, "server.db"), { readOnly: true });
      try {
        expect(received.prepare("SELECT id FROM sessions WHERE parent_id IS NULL").all()).toEqual([
          { id },
        ]);
        checkMoveFamily({ db: received, dataDir: desk.data }, id, png);
      } finally {
        received.close();
      }
      if (scenario === "return") {
        await press(desk, hub, { uses: true });
        await press(lamp, hub, { takes: true });
        await linkTo(desk, lamp, hub);
        await lineOpens(desk, lamp);
        await startMove(desk, lamp, id, project);
        const result = async () =>
          (await desk.app.client.call("sessions.get", { sessions: [id] })).sessions[0]!.data.move;
        await expect
          .poll(result, slow)
          .toMatchObject({ step: expect.stringMatching(/done|failed/) });
        const returned = await result();
        expect(returned).toMatchObject({ step: "done" });
        if (returned?.step !== "done") throw new Error();
        const home = await lamp.app.client.call("sessions.worktree", { session: returned.session });
        expect(home.sessionFolder.startsWith(join(lamp.data, "worktrees") + "/")).toBe(true);
        expect(snapshot(home.sessionFolder).slice(1)).toEqual(before.slice(1));
        expect((await desk.app.client.call("sessions.queue", { session: id })).entries).toEqual([]);
        expect(
          (await lamp.app.client.call("sessions.queue", { session: returned.session })).entries,
        ).toMatchObject([{ text: "queue", held: true }]);
        return;
      }
      const prompt = join(desk.home, "prompt");
      expect(existsSync(prompt)).toBe(false);
      await desk.app.client.call("directory.subscribe", {});
      await turn(desk.app, id, "continue here");
      const text = readFileSync(prompt, "utf8");
      expect(text).toContain("Whaleshark prepared");
      expect(text).toContain("See this");
      expect(text.endsWith("continue here")).toBe(true);
    },
  );
});
