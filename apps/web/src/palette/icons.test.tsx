import { Clock, GitBranch, Settings, SunMoon } from "lucide-react";
import { expect, test } from "vite-plus/test";
import { commandIcon } from "./icons";

test("a command's icon follows its area, and a second step has its own", () => {
  const icon = (id: string) => commandIcon(id, "").type;
  expect(icon("settings.about")).toBe(Settings);
  expect(icon("git.commit")).toBe(GitBranch);
  expect(icon("palette.automation")).toBe(Clock);
  expect(icon("appearance.dark")).toBe(SunMoon);
});
