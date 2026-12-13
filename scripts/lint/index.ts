import suppressionreason from "./suppression-reason.ts";
import { definePlugin } from "vite-plus/lint/plugins";
import boundary from "../app-boundary.ts";
export default definePlugin({
  meta: { name: "workspace" },
  rules: {
    "app-boundary": boundary,
    "suppression-reason": suppressionreason,
  },
});
