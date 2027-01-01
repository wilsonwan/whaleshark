import { expect, test } from "vite-plus/test";
import { entityKinds, gitAutoPullStatusSchema } from "./directory.ts";
import { maxPathLength } from "./paths.ts";
import { projectChoicesMethods } from "./project-choices.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";

test("a computer can switch automatic updates on or off and only a folder can inherit", () => {
  for (const gitAutoPull of [true, false, null]) {
    const params = { project: "p", gitAutoPull };
    expect(projectChoicesMethods["projects.setChoices"].params.parse(params)).toEqual(params);
    expect(settingsUpdateParamsSchema.safeParse({ gitAutoPull }).success).toBe(
      gitAutoPull !== null,
    );
  }
  const folder = { name: "shop", path: "/shop" };
  expect(entityKinds.project.data.parse(folder)).toEqual(folder);
  const data = {
    ...folder,
    gitAutoPull: false,
    gitAutoPullStatus: { state: "skipped", reason: "untracked", behind: 2 },
  };
  expect(entityKinds.project.data.parse(data)).toEqual(data);
});

test("status bounds the branch and distance and explains every refusal", () => {
  for (const state of ["current", "checking", "updated"])
    expect(gitAutoPullStatusSchema.safeParse({ state, behind: 0 }).success).toBe(true);
  for (const state of ["failed", "skipped"]) {
    expect(gitAutoPullStatusSchema.safeParse({ state }).success).toBe(false);
    const status = { state, reason: "git" };
    expect(gitAutoPullStatusSchema.parse(status)).toEqual(status);
    for (const behind of [-1, 1.2])
      expect(gitAutoPullStatusSchema.safeParse({ ...status, behind }).success).toBe(false);
    const branch = "x".repeat(maxPathLength + 1);
    expect(gitAutoPullStatusSchema.safeParse({ ...status, branch }).success).toBe(false);
  }
});
