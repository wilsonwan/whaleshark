import { Hash, History, SunMoon } from "lucide-react";
import { expect, test } from "vite-plus/test";
import { commands } from "../commands";
import { iconFor } from "./icons";
import { stepCommand, stepTitles, type Step } from "./steps";

test("every command and second step has an icon that fits it", () => {
  const steps = (Object.keys(stepTitles) as Step[]).map((step) => stepCommand(step, true));
  expect([...commands, ...steps].filter(({ id }) => !iconFor(id)).map(({ id }) => id)).toEqual([]);
  expect(iconFor("appearance.switch")).toBe(SunMoon);
  expect(iconFor("session.place9")).toBe(Hash);
  expect(iconFor("session.recent")).toBe(History);
});
