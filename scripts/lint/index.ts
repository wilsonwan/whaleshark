import runnerDefaults from "./runner-defaults.ts";
import polling from "./polling.ts";
import clockAssertion from "./clock-assertion.ts";
import realSleep from "./real-sleep.ts";
import droppedError from "./dropped-error.ts";
import savedSettings from "./saved-settings.ts";
import suppressionReason from "./suppression-reason.ts";
import { definePlugin } from "vite-plus/lint/plugins";
import cleanBeforeCut from "./clean-before-cut.ts";
import boundary from "../app-boundary.ts";
export default definePlugin({
  meta: { name: "workspace" },
  rules: {
    "app-boundary": boundary,
    "clean-before-cut": cleanBeforeCut,
    "runner-defaults": runnerDefaults,
    polling,
    "clock-assertion": clockAssertion,
    "real-sleep": realSleep,
    "dropped-error": droppedError,
    "saved-settings": savedSettings,
    "suppression-reason": suppressionReason,
  },
});
