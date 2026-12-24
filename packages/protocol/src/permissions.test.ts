import { describe, expect, test } from "vite-plus/test";
import { agentSchema } from "./agents.ts";
import { entityListSchema, settingsEntityId } from "./directory.ts";
import { projectsSetTrustParamsSchema, projectSchema } from "./projects.ts";
import { offeredModesSchema } from "./permissions.ts";
import {
  sessionsAnswerParamsSchema,
  sessionsSetModeParamsSchema,
  sessionsStartParamsSchema,
} from "./sessions.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";

const id = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const kept = (list: unknown[]) => entityListSchema.parse(list).length === list.length;
const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("modes a client sends", () => {
  test.each(["plan", "Ask", null])("%s is off the ladder", (mode) => {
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
});
