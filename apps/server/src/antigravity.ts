import type { AcpHooks } from "./acp-hooks.ts";

export const antigravity: AcpHooks = {
  id: "antigravity",
  name: "Antigravity",
  program: { file: "agy" },
  args: ["acp"],
  minimumVersion: "antigravity",
  signedIn: { args: ["login", "--status"], signedIn: [0], signedOut: [1] },
  fullAccessBase: "accept-edits",
};
