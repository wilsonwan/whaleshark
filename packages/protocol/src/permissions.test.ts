import { describe, expect, test } from "vite-plus/test";
import { agentSchema, agentsListResultSchema } from "./agents.ts";
import {
  directoryChangedSchema,
  directorySubscribeResultSchema,
  entityListSchema,
  settingsEntityId,
} from "./directory.ts";
import { eventExamples, messageExamples, methodExamples } from "./examples.ts";
import { errorCode } from "./messages.ts";
import { methods } from "./methods.ts";
import {
  projectsSetTrustParamsSchema,
  projectsSetTrustResultSchema,
  projectSchema,
} from "./projects.ts";
import {
  maxOfferedModes,
  offeredModesSchema,
  permissionModes,
  projectTrustReadSchema,
  projectTrusts,
} from "./permissions.ts";
import {
  sessionsAnswerParamsSchema,
  sessionsSetModeParamsSchema,
  sessionsSetModeResultSchema,
  sessionsStartParamsSchema,
} from "./sessions.ts";
import { settingsUpdateParamsSchema, settingsUpdateResultSchema } from "./settings.ts";

const id = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const kept = (list: unknown[]) => entityListSchema.parse(list).length === list.length;
const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("the method table and examples", () => {
  test("the new methods are in the table with their schemas", () => {
    expect(methods["sessions.setMode"].params).toBe(sessionsSetModeParamsSchema);
    expect(methods["sessions.setMode"].result).toBe(sessionsSetModeResultSchema);
    expect(methods["projects.setTrust"].params).toBe(projectsSetTrustParamsSchema);
    expect(methods["projects.setTrust"].result).toBe(projectsSetTrustResultSchema);
    expect(methods["settings.update"].params).toBe(settingsUpdateParamsSchema);
    expect(methods["settings.update"].result).toBe(settingsUpdateResultSchema);
  });

  test("the examples cover every mode and every trust", () => {
    const modes = methodExamples["sessions.setMode"].params.map(
      (params) => (params as { mode: string }).mode,
    );
    expect(modes).toContain("ask");
    expect(modes).toContain("full-access");
    const trusts = methodExamples["projects.setTrust"].params.map(
      (params) => (params as { trust: string }).trust,
    );
    expect(new Set(trusts)).toEqual(new Set(projectTrusts));
    expect(methodExamples["sessions.start"].params).toContainEqual(
      expect.objectContaining({ mode: "accept-edits" }),
    );
  });

  test("the mode_unavailable error has an example", () => {
    expect(errorCode.modeUnavailable).toBe("mode_unavailable");
    expect(messageExamples.reply).toContainEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "mode_unavailable" }) }),
    );
  });

  test("the examples hold a settings entity, a project of each trust and a session with a mode", () => {
    const entities = [
      ...methodExamples["directory.subscribe"].result.flatMap(
        (result) => directorySubscribeResultSchema.parse(result).entities,
      ),
      ...eventExamples["directory.changed"].flatMap(
        (event) => directoryChangedSchema.parse(event).entities,
      ),
    ];
    expect(entities).toContainEqual(
      expect.objectContaining({ kind: "settings", id: settingsEntityId }),
    );
    for (const trust of projectTrusts) {
      expect(entities, trust).toContainEqual(
        expect.objectContaining({ kind: "project", data: expect.objectContaining({ trust }) }),
      );
    }
    expect(entities).toContainEqual(
      expect.objectContaining({
        kind: "session",
        data: expect.objectContaining({ mode: expect.any(String) }),
      }),
    );
  });

  test("agents.list has an example with modes", () => {
    const withModes = methodExamples["agents.list"].result
      .flatMap((result) => agentsListResultSchema.parse(result).agents)
      .filter((agent) => agent.permissionModes !== undefined);
    expect(withModes.length).toBeGreaterThan(0);
  });
});

describe("modes a client sends", () => {
  test.each(permissionModes)("%s is a mode", (mode) => {
    expect(accepts(sessionsStartParamsSchema, { project: id, agent: "fake", mode })).toBe(true);
    expect(accepts(sessionsSetModeParamsSchema, { session: id, mode })).toBe(true);
    expect(accepts(settingsUpdateParamsSchema, { defaultPermissionMode: mode })).toBe(true);
  });

  test.each(["plan", "", "Ask", "full access", 1, null])("%s is off the ladder", (mode) => {
    expect(accepts(sessionsStartParamsSchema, { project: id, agent: "fake", mode })).toBe(false);
    expect(accepts(sessionsSetModeParamsSchema, { session: id, mode })).toBe(false);
    expect(accepts(settingsUpdateParamsSchema, { defaultPermissionMode: mode })).toBe(false);
  });

  test("sessions.start works without a mode, and sessions.setMode needs one", () => {
    expect(accepts(sessionsStartParamsSchema, { project: id, agent: "fake" })).toBe(true);
    expect(accepts(sessionsSetModeParamsSchema, { session: id })).toBe(false);
  });
});

describe("settings.update params", () => {
  test("any one setting, or both, is valid", () => {
    expect(accepts(settingsUpdateParamsSchema, { defaultProjectTrust: "trusted" })).toBe(true);
    expect(
      accepts(settingsUpdateParamsSchema, {
        defaultPermissionMode: "ask",
        defaultProjectTrust: "untrusted",
      }),
    ).toBe(true);
  });

  test("an empty object is refused", () => {
    expect(accepts(settingsUpdateParamsSchema, {})).toBe(false);
  });

  test("an unknown setting is refused, even beside a known one", () => {
    expect(accepts(settingsUpdateParamsSchema, { theme: "dark" })).toBe(false);
    expect(
      accepts(settingsUpdateParamsSchema, { defaultPermissionMode: "ask", theme: "dark" }),
    ).toBe(false);
  });

  test("a trust off the three values is refused", () => {
    expect(accepts(settingsUpdateParamsSchema, { defaultProjectTrust: "maybe" })).toBe(false);
  });
});

describe("projects.setTrust params", () => {
  test.each(projectTrusts)("%s is a trust", (trust) => {
    expect(accepts(projectsSetTrustParamsSchema, { project: id, trust })).toBe(true);
  });

  test("any other trust, and a missing field, are refused", () => {
    expect(accepts(projectsSetTrustParamsSchema, { project: id, trust: "maybe" })).toBe(false);
    expect(accepts(projectsSetTrustParamsSchema, { project: id })).toBe(false);
    expect(accepts(projectsSetTrustParamsSchema, { trust: "ask" })).toBe(false);
  });
});

describe("trust answers", () => {
  const answer = (value: unknown) =>
    accepts(sessionsAnswerParamsSchema, { session: id, request: "r1", answer: value });

  test("a trust answer is a boolean", () => {
    expect(answer({ kind: "trust", trusted: true })).toBe(true);
    expect(answer({ kind: "trust", trusted: false })).toBe(true);
    expect(answer({ kind: "trust" })).toBe(false);
    expect(answer({ kind: "trust", trusted: "yes" })).toBe(false);
  });
});

describe("offered modes", () => {
  test("a mode or an enforcer this version does not know is dropped", () => {
    expect(
      offeredModesSchema.parse([
        { mode: "ask", enforcedBy: "agent" },
        { mode: "plan", enforcedBy: "agent" },
        { mode: "auto", enforcedBy: "sandbox" },
        { mode: "full-access", enforcedBy: "app" },
      ]),
    ).toEqual([
      { mode: "ask", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "app" },
    ]);
  });

  test("an entry must still be bounded text, and the list holds at most 64", () => {
    expect(accepts(offeredModesSchema, [{ mode: "", enforcedBy: "agent" }])).toBe(false);
    expect(accepts(offeredModesSchema, [{ mode: "x".repeat(65), enforcedBy: "agent" }])).toBe(
      false,
    );
    expect(accepts(offeredModesSchema, [{ mode: "ask", enforcedBy: "x".repeat(65) }])).toBe(false);
    const list = (count: number) =>
      Array.from({ length: count }, () => ({ mode: "plan", enforcedBy: "agent" }));
    expect(accepts(offeredModesSchema, list(maxOfferedModes))).toBe(true);
    expect(accepts(offeredModesSchema, list(maxOfferedModes + 1))).toBe(false);
  });

  test("an agent without permissionModes still parses", () => {
    const entry = { id: "fake", name: "Fake", state: "ready", version: null, message: null };
    expect(agentSchema.parse(entry)).toEqual(entry);
  });

  test("an agent's modes are read with the unknown ones dropped", () => {
    const parsed = agentSchema.parse({
      id: "fake",
      name: "Fake",
      state: "ready",
      version: null,
      message: null,
      permissionModes: [
        { mode: "plan", enforcedBy: "agent" },
        { mode: "ask", enforcedBy: "agent" },
      ],
    });
    expect(parsed.permissionModes).toEqual([{ mode: "ask", enforcedBy: "agent" }]);
  });
});

describe("project trust as a client reads it", () => {
  test.each(projectTrusts)("%s is read as itself", (trust) => {
    expect(projectTrustReadSchema.parse(trust)).toBe(trust);
  });

  test("a value this version does not know is read as ask", () => {
    expect(projectTrustReadSchema.parse("sandboxed")).toBe("ask");
  });

  test("a project read from a method or the directory has the same rule", () => {
    const project = { id, name: "api", path: "/a", trust: "sandboxed" };
    expect(projectSchema.parse(project).trust).toBe("ask");
    const [entity] = entityListSchema.parse([
      { kind: "project", id, seq: 1, data: { name: "api", path: "/a", trust: "sandboxed" } },
    ]);
    expect(entity).toMatchObject({ data: { trust: "ask" } });
  });
});

describe("older shapes and the settings kind", () => {
  test("a project and a session without the new fields still parse", () => {
    const [project, session] = entityListSchema.parse([
      { kind: "project", id, seq: 1, data: { name: "api", path: "/a" } },
      {
        kind: "session",
        id: "s1",
        seq: 2,
        data: {
          project: id,
          agent: "fake",
          title: "",
          state: "idle",
          created: 1,
          lastActivity: 1,
        },
      },
    ]);
    expect(project?.data).toEqual({ name: "api", path: "/a" });
    expect(session?.data).not.toHaveProperty("mode");
  });

  test("a session's mode is an open string of 1 to 64 characters", () => {
    const session = (mode: unknown) =>
      kept([
        {
          kind: "session",
          id: "s1",
          seq: 2,
          data: {
            project: id,
            agent: "fake",
            title: "",
            state: "idle",
            created: 1,
            lastActivity: 1,
            mode,
          },
        },
      ]);
    expect(session("plan")).toBe(true);
    expect(session("m".repeat(64))).toBe(true);
    expect(session("m".repeat(65))).toBe(false);
    expect(session("")).toBe(false);
  });

  test("a settings entity parses, with an unknown default mode kept and an unknown trust read as ask", () => {
    const [entity] = entityListSchema.parse([
      {
        kind: "settings",
        id: settingsEntityId,
        seq: 3,
        data: { defaultPermissionMode: "plan", defaultProjectTrust: "sandboxed" },
      },
    ]);
    expect(entity).toEqual({
      kind: "settings",
      id: "machine",
      seq: 3,
      data: { defaultPermissionMode: "plan", defaultProjectTrust: "ask" },
    });
  });

  test("a settings entity needs both settings", () => {
    const settings = (data: unknown) => kept([{ kind: "settings", id: "machine", seq: 1, data }]);
    expect(settings({ defaultPermissionMode: "ask" })).toBe(false);
    expect(settings({ defaultProjectTrust: "ask" })).toBe(false);
  });
});
