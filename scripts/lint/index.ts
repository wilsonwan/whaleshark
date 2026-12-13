import runnerDefaults from "./runner-defaults.ts";
import polling from "./polling.ts";
import clockAssertion from "./clock-assertion.ts";
import realSleep from "./real-sleep.ts";
import droppedError from "./dropped-error.ts";
import suppressionreason from "./suppression-reason.ts";
import { definePlugin } from "vite-plus/lint/plugins";
import boundary from "../app-boundary.ts";
export default definePlugin({
  meta: { name: "workspace" },
  rules: {
    "app-boundary": boundary,
    "runner-defaults": runnerDefaults,
    polling: polling,
    "clock-assertion": clockAssertion,
    "real-sleep": realSleep,
    "dropped-error": droppedError,
    "suppression-reason": suppressionreason,
  },
});
