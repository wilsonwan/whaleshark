import { expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { projectChoicesMethods } from "./project-choices.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";

const choices = projectChoicesMethods["projects.setChoices"].params;
const folder = { project: "atlas" };
const project = { name: "Atlas", path: "/atlas" };
const settings = { defaultPermissionMode: "ask", defaultProjectTrust: "ask" };

test("title instructions stand alone, clear on blank text and stay absent on older updates", () => {
  for (const titleInstructions of ["", " \n\t ", "  Kurz.\n\tAuf Deutsch.  ", "🌊".repeat(500)]) {
    const change = { titleInstructions: titleInstructions.trim() ? titleInstructions : "" };
    expect(settingsUpdateParamsSchema.parse({ titleInstructions })).toEqual(change);
    expect(choices.parse({ ...folder, titleInstructions })).toEqual({ ...folder, ...change });
    expect(entityKinds.settings.data.parse({ ...settings, titleInstructions })).toEqual({
      ...settings,
      ...change,
    });
    expect(entityKinds.project.data.parse({ ...project, titleInstructions })).toEqual({
      ...project,
      ...change,
    });
  }
  expect(settingsUpdateParamsSchema.parse({ keepAwake: false })).toEqual({ keepAwake: false });
  expect(choices.parse({ ...folder, icon: null })).toEqual({ ...folder, icon: null });
  expect(entityKinds.project.data.parse(project)).toEqual(project);
  expect(entityKinds.settings.data.parse(settings)).toEqual(settings);
});

test("both scopes reject controls and extra bytes before treating whitespace as a clear", () => {
  for (const titleInstructions of [
    "🌊".repeat(500) + "!",
    " ".repeat(2001),
    "\r",
    "\0",
    "a\u007f",
    "b\u0085",
    null,
  ]) {
    expect(settingsUpdateParamsSchema.safeParse({ titleInstructions }).success).toBe(false);
    expect(choices.safeParse({ ...folder, titleInstructions }).success).toBe(false);
    expect(entityKinds.settings.data.safeParse({ ...settings, titleInstructions }).success).toBe(
      false,
    );
    expect(entityKinds.project.data.safeParse({ ...project, titleInstructions }).success).toBe(
      false,
    );
  }
});
