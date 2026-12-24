import { permissionModes, type OfferedMode, type PermissionMode } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { AgentModes, checkAdapterModes, chooseMode } from "./agent-modes.ts";
import { ExitError, exitCode } from "./exit.ts";
import { modesAdapter } from "./test-adapters.ts";

const agent = (mode: PermissionMode): OfferedMode => ({ mode, enforcedBy: "agent" });

describe("choosing a mode", () => {
  test.each<[string, PermissionMode[], PermissionMode, PermissionMode | undefined]>([
    ["the preferred mode when offered", ["ask", "auto", "full-access"], "auto", "auto"],
    [
      "the most permissive mode below it",
      ["ask", "accept-edits", "full-access"],
      "auto",
      "accept-edits",
    ],
    ["a mode below it, not one above it", ["ask", "full-access"], "auto", "ask"],
    [
      "nothing when only modes above are offered",
      ["auto", "full-access"],
      "accept-edits",
      undefined,
    ],
  ])("%s", (_, offered, preferred, chosen) => {
    expect(chooseMode(offered, preferred)).toBe(chosen);
  });

  test.each(permissionModes)(
    "a mode that is the only one is chosen unless it is looser than the preferred one: %s",
    (mode) => {
      const at = permissionModes.indexOf(mode);
      for (const [index, preferred] of permissionModes.entries())
        expect(chooseMode([mode], preferred)).toBe(index >= at ? mode : undefined);
    },
  );
});

describe("the modes of the adapters", () => {
  function problem(modes: readonly OfferedMode[]): string {
    try {
      checkAdapterModes([modesAdapter("odd", modes)]);
    } catch (error) {
      expect(error).toBeInstanceOf(ExitError);
      expect((error as ExitError).exitCode).toBe(exitCode.failed);
      return (error as ExitError).message;
    }
    throw new Error("The modes were accepted");
  }

  test("a list in ladder order, each mode once, passes", () => {
    expect(() =>
      checkAdapterModes([
        modesAdapter("one", [agent("full-access")]),
        modesAdapter("two", permissionModes.map(agent)),
        modesAdapter("three", [agent("ask"), agent("full-access")]),
      ]),
    ).not.toThrow();
    expect(() => checkAdapterModes([])).not.toThrow();
  });

  test("an adapter that offers no mode stops the start, naming the agent", () => {
    expect(problem([])).toBe("The agent odd offers no permission mode");
  });

  test("a mode off the ladder stops the start, and a long one is cut", () => {
    expect(problem([{ mode: "plan" as PermissionMode, enforcedBy: "agent" }])).toBe(
      'The agent odd offers the mode "plan", which is not on the ladder',
    );
    const long = problem([{ mode: "p".repeat(500) as PermissionMode, enforcedBy: "agent" }]);
    expect(long.length).toBeLessThan(200);
  });

  test("a mode twice stops the start", () => {
    expect(problem([agent("ask"), agent("ask")])).toBe("The agent odd offers the mode ask twice");
  });

  test("a mode out of ladder order stops the start", () => {
    expect(problem([agent("full-access"), agent("ask")])).toBe(
      "The agent odd offers the mode ask out of the ladder's order",
    );
  });

  test("auto enforced by the app stops the start", () => {
    expect(problem([agent("ask"), { mode: "auto", enforcedBy: "app" }])).toBe(
      "The agent odd offers the mode auto enforced by the app, and only the agent may enforce it",
    );
  });
});

describe("the modes an agent offers now", () => {
  function setup() {
    const logs: string[] = [];
    const adapters = [
      modesAdapter("one", [agent("ask"), agent("accept-edits"), agent("full-access")]),
      modesAdapter("two", [agent("full-access")]),
    ];
    return { logs, adapters, modes: new AgentModes(adapters, (line) => logs.push(line)) };
  }

  test("a refused mode is no longer offered, the others are, and one line is logged", () => {
    const { modes, logs } = setup();
    modes.narrow("one", "accept-edits", "Not on this plan.");
    expect(modes.offered("one").map((offer) => offer.mode)).toEqual(["ask", "full-access"]);
    expect(modes.offers("one", "accept-edits")).toBe(false);
    expect(modes.offers("two", "full-access")).toBe(true);
    expect(logs).toEqual([
      'Stopped offering the mode accept-edits of the agent one: the agent refused it with "Not on this plan."',
    ]);
  });

  test("the same mode refused again logs nothing more, and another mode logs its own line", () => {
    const { modes, logs } = setup();
    modes.narrow("one", "ask", "No.");
    modes.narrow("one", "ask", "No again.");
    expect(logs).toHaveLength(1);
    modes.narrow("one", "full-access", "No.");
    expect(logs).toHaveLength(2);
    expect(modes.offered("one").map((offer) => offer.mode)).toEqual(["accept-edits"]);
  });

  test("a mode the adapter does not declare, or an agent the server lacks, is ignored without a line", () => {
    const { modes, logs } = setup();
    modes.narrow("one", "auto", "No.");
    modes.narrow("nobody", "ask", "No.");
    expect(logs).toEqual([]);
    expect(modes.offered("one")).toHaveLength(3);
  });

  test("the text in the log line is quoted and cut", () => {
    const { modes, logs } = setup();
    modes.narrow("one", "ask", `line one\nline two ${"x".repeat(500)}`);
    const [line] = logs;
    expect(line).toContain("\\u000a");
    expect(line).not.toContain("\n");
    expect(line?.length).toBeLessThan(400);
    expect(line?.endsWith('"...')).toBe(true);
  });
});
