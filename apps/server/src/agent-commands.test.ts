import { agentCommandSchema } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import {
  badCommandReason,
  commandsNotAListReason,
  cutCommandsReason,
  readCommands,
  repeatedCommandReason,
  secretCommandReason,
  SessionCommands,
} from "./agent-commands.ts";

const command = (name: string, description: string | null = null, hint: string | null = null) => ({
  name,
  description,
  hint,
});

const named = (count: number, prefix = "command") =>
  Array.from({ length: count }, (_, index) => command(`${prefix}-${index + 1}`));

function read(reported: unknown) {
  const reasons: string[] = [];
  const commands = readCommands(reported, (reason) => reasons.push(reason));
  return { commands, reasons };
}

describe("reading a reported list", () => {
  test("keeps valid commands in the agent's order, with their fields", () => {
    const reported = [command("review", "Review the last change", "<path>"), command("summary")];
    expect(read(reported)).toEqual({ commands: reported, reasons: [] });
  });

  test("a value that is not an array is one dropped event and no list", () => {
    expect(read({ name: "review" })).toEqual({
      commands: undefined,
      reasons: [commandsNotAListReason],
    });
  });

  test("a command that breaks a rule is dropped, and the rest are kept", () => {
    const { commands, reasons } = read([
      command("first"),
      command("has space"),
      command("/slash"),
      command(""),
      command("long", "d".repeat(1001)),
      command("hinted", null, "h".repeat(201)),
      { name: "no-fields" },
      "text",
      null,
      command("last"),
    ]);
    expect(commands?.map(({ name }) => name)).toEqual(["first", "last"]);
    expect(reasons).toEqual(Array(8).fill(badCommandReason));
  });

  test("a command whose name an earlier one has is dropped, and the first is kept", () => {
    const { commands, reasons } = read([
      command("same", "the first"),
      command("other"),
      command("same", "the second"),
    ]);
    expect(commands).toEqual([command("same", "the first"), command("other")]);
    expect(reasons).toEqual([repeatedCommandReason]);
  });

  test("keeps 500 commands, and drops the rest as one event", () => {
    const { commands, reasons } = read(named(501));
    expect(commands).toHaveLength(500);
    expect(commands?.at(-1)?.name).toBe("command-500");
    expect(reasons).toEqual([cutCommandsReason]);
  });

  test("a list of exactly 500 is kept whole and drops nothing", () => {
    const { commands, reasons } = read(named(500));
    expect(commands).toHaveLength(500);
    expect(reasons).toEqual([]);
  });

  test("the 500 count only kept commands, so bad ones in front do not shorten the list", () => {
    const { commands, reasons } = read([
      command("has space"),
      command("same"),
      command("same"),
      ...named(600),
    ]);
    expect(commands).toHaveLength(500);
    expect(commands?.[0]?.name).toBe("same");
    expect(reasons).toEqual([badCommandReason, repeatedCommandReason, cutCommandsReason]);
  });

  test("a reason holds no text of a command", () => {
    const { reasons } = read([
      command("secret name", "secret description"),
      command("a"),
      command("a"),
    ]);
    for (const reason of reasons) expect(reason).not.toContain("secret");
  });
});

describe("the lists kept per session", () => {
  const neverOpen = () => false;
  const ignore = () => {};
  const same = (text: string) => text;

  test("a session with no report has no commands and is not known", () => {
    expect(new SessionCommands(neverOpen).get("a")).toEqual({ commands: [], known: false });
  });

  test("each report replaces the list before it", () => {
    const store = new SessionCommands(neverOpen);
    store.report("a", [command("one"), command("two")], ignore, same);
    store.report("a", [command("three")], ignore, same);
    expect(store.get("a")).toEqual({ commands: [command("three")], known: true });
  });

  test("a report that is not an array leaves the list as it was", () => {
    const store = new SessionCommands(neverOpen);
    const reasons: string[] = [];
    store.report("a", [command("one")], ignore, same);
    store.report("a", "none", (reason) => reasons.push(reason), same);
    expect(store.get("a")).toEqual({ commands: [command("one")], known: true });
    expect(reasons).toEqual([commandsNotAListReason]);
  });

  test("descriptions and hints are cleaned, and a command whose name would change is dropped", () => {
    const store = new SessionCommands(neverOpen);
    const reasons: string[] = [];
    const reported = [command("deploy", "Uses abcd", "<abcd>"), command("run-abcd"), command("go")];
    const drop = (reason: string) => reasons.push(reason);
    store.report("a", reported, drop, (text) => text.replaceAll("abcd", "[secret]"));
    expect(store.get("a").commands).toEqual([
      command("deploy", "Uses [secret]", "<[secret]>"),
      command("go"),
    ]);
    expect(reasons).toEqual([secretCommandReason]);
  });

  test("a cleaned description and hint still fit their limits", () => {
    const store = new SessionCommands(neverOpen);
    const long = command("long", "ab".repeat(500), "ab".repeat(100));
    store.report("a", [long], ignore, (text) => text.replaceAll("ab", "[secret]"));
    for (const each of store.get("a").commands)
      expect(agentCommandSchema.safeParse(each).success).toBe(true);
    expect(store.get("a").commands).toHaveLength(1);
  });

  test("an empty report is a known list of none", () => {
    const store = new SessionCommands(neverOpen);
    store.report("a", [], ignore, same);
    expect(store.get("a")).toEqual({ commands: [], known: true });
  });

  test("a list stays when the session's process has ended, which the store is not told of", () => {
    const open = new Set(["a"]);
    const store = new SessionCommands((id) => open.has(id));
    store.report("a", [command("one")], ignore, same);
    open.delete("a");
    expect(store.get("a")).toEqual({ commands: [command("one")], known: true });
  });

  describe("at most 200 sessions", () => {
    const sessionIds = (count: number) => Array.from({ length: count }, (_, index) => `s-${index}`);

    test("the 201st session's report lets go of the list reported longest ago", () => {
      const store = new SessionCommands(neverOpen);
      for (const id of sessionIds(201)) store.report(id, [command(id)], ignore, same);
      const known = sessionIds(201).filter((id) => store.get(id).known);
      expect(known).toHaveLength(200);
      expect(store.get("s-0")).toEqual({ commands: [], known: false });
      expect(store.get("s-1").known).toBe(true);
      expect(store.get("s-200").known).toBe(true);
    });

    test("a session that already has a list does not let go of another", () => {
      const store = new SessionCommands(neverOpen);
      for (const id of sessionIds(200)) store.report(id, [command(id)], ignore, same);
      store.report("s-0", [command("again")], ignore, same);
      expect(sessionIds(200).every((id) => store.get(id).known)).toBe(true);
      expect(store.get("s-0").commands).toEqual([command("again")]);
    });

    test("a report counts as the latest, so the next let go is the one after it", () => {
      const store = new SessionCommands(neverOpen);
      for (const id of sessionIds(200)) store.report(id, [command(id)], ignore, same);
      store.report("s-0", [command("again")], ignore, same);
      store.report("new", [command("new")], ignore, same);
      expect(store.get("s-0").known).toBe(true);
      expect(store.get("s-1").known).toBe(false);
      expect(store.get("new").known).toBe(true);
    });

    test("a list of a session with no open process is let go before one with an open process", () => {
      const open = new Set(["s-0", "s-1", "s-3"]);
      const store = new SessionCommands((id) => open.has(id));
      for (const id of sessionIds(200)) store.report(id, [command(id)], ignore, same);
      store.report("new", [command("new")], ignore, same);
      expect(store.get("s-2").known).toBe(false);
      for (const id of ["s-0", "s-1", "s-3", "s-4", "new"]) expect(store.get(id).known).toBe(true);
    });

    test("when every session is open, the list reported longest ago is let go", () => {
      const store = new SessionCommands(() => true);
      for (const id of sessionIds(200)) store.report(id, [command(id)], ignore, same);
      store.report("new", [command("new")], ignore, same);
      expect(store.get("s-0").known).toBe(false);
      expect(store.get("s-1").known).toBe(true);
      expect(store.get("new").known).toBe(true);
    });

    test("a list that was let go is known again once its agent reports", () => {
      const store = new SessionCommands(neverOpen);
      for (const id of sessionIds(201)) store.report(id, [command(id)], ignore, same);
      store.report("s-0", [command("back")], ignore, same);
      expect(store.get("s-0")).toEqual({ commands: [command("back")], known: true });
      expect(store.get("s-1").known).toBe(false);
    });
  });
});
