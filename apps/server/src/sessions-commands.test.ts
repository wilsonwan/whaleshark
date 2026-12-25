import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { setup, refusalOf, projectId, tick } from "./sessions-test-support.ts";

describe("slash commands", () => {
  const withCommands = { capabilities: { commands: true } };
  const command = (name: string) => ({ name, description: null, hint: null });
  const list = (...names: string[]) => ({
    type: "commands" as const,
    commands: names.map(command),
  });

  test("an agent that does not declare commands is unsupported, naming the agent", async () => {
    const { running, sessions } = setup();
    const id = await running();
    expect(refusalOf(() => sessions.commands({ session: id }))).toEqual({
      code: "unsupported",
      message: 'The agent "test" does not list slash commands',
    });
  });

  test("a session whose agent has reported nothing has no commands and is not known", () => {
    const { sessions } = setup(withCommands);
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    expect(sessions.commands({ session: id })).toEqual({ commands: [], known: false });
  });

  test.each(["running", "exited", "archived"])(
    "a trust change clears commands until a new adapter reports (%s)",
    async (state) => {
      const { sessions, projects, running, report, last } = setup({
        capabilities: { commands: true, steer: true },
      });
      const session = await running();
      report(list("example"));
      if (state !== "running") report({ type: "turn-ended", outcome: "done" });
      if (state === "exited") report({ type: "exited", code: 0, signal: null });
      if (state === "archived") await sessions.archive({ session, archived: true });
      projects.setTrust(projectId, "untrusted");
      sessions.trustChanged(projectId);
      expect(sessions.commands({ session }).commands).toEqual([]);
      if (state === "archived") await sessions.archive({ session, archived: false });
      last().options.report(list("old"));
      expect(sessions.commands({ session }).commands).toEqual([]);
      if (state === "running") {
        sessions.send({ session, text: "/example", delivery: "steer" });
        expect(last().steers[0]?.text).toBe("/example");
        report({ type: "message-taken", key: last().steers[0]!.key });
        report({ type: "turn-ended", outcome: "done" });
      }
      sessions.send({ session, text: "again" });
      await tick();
      expect(last().options.trusted).toBe(false);
      expect(sessions.commands({ session }).commands).toEqual([]);
      report(list("new"));
      expect(sessions.commands({ session }).commands).toEqual([command("new")]);
    },
  );

  test("a list reported while a turn runs is returned, and each report replaces the one before", async () => {
    const { running, report, sessions } = setup(withCommands);
    const id = await running();
    report(list("one", "two"));
    expect(sessions.commands({ session: id })).toEqual({
      commands: [command("one"), command("two")],
      known: true,
    });
    report(list("three"));
    expect(sessions.commands({ session: id }).commands).toEqual([command("three")]);
  });

  test("a list reported with no turn running is kept the same way", async () => {
    const { running, report, sessions, state } = setup(withCommands);
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    expect(state(id)).toBe("done");
    report(list("between"));
    expect(sessions.commands({ session: id })).toEqual({
      commands: [command("between")],
      known: true,
    });
  });

  test("a list is kept when the agent's process ends", async () => {
    const { running, report, sessions } = setup(withCommands);
    const id = await running();
    report(list("kept"));
    report({ type: "turn-ended", outcome: "done" });
    report({ type: "exited", code: 0, signal: null });
    expect(sessions.commands({ session: id })).toEqual({
      commands: [command("kept")],
      known: true,
    });
  });

  test("a list reported by an agent that does not declare commands is dropped and logged", async () => {
    const { running, report, dropped, failed } = setup();
    const id = await running();
    report(list("one"));
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a list of commands from an agent that lists none`,
    ]);
    expect(failed).toEqual([]);
  });

  test("a bad command is dropped and logged without its text, and the rest are kept", async () => {
    const { running, report, sessions, dropped } = setup(withCommands);
    const id = await running();
    report({
      type: "commands",
      commands: [command("good"), { name: "has space", description: "secret", hint: null }],
    });
    expect(sessions.commands({ session: id }).commands).toEqual([command("good")]);
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a command that breaks the rules for a command`,
    ]);
  });

  test("a value that is not an array is one dropped event and keeps the list before it", async () => {
    const { running, report, sessions, dropped } = setup(withCommands);
    const id = await running();
    report(list("kept"));
    report({ type: "commands", commands: "none" } as unknown as AdapterEvent);
    expect(sessions.commands({ session: id }).commands).toEqual([command("kept")]);
    expect(dropped(id)).toEqual([
      `Dropped an event of session ${id}: a list of commands that is not an array`,
    ]);
  });
});
