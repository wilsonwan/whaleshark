import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentAdapter } from "../adapter.ts";
import { fakeAdapter } from "../fake-agent.ts";

export const setupAdapter: AgentAdapter = {
  ...fakeAdapter,
  setup: {
    install: { command: '"$HOME/install"', docs: "https://example.org/install" },
    signIn: {
      program: (env) => ({ command: join(env.HOME, "agent"), args: ["own"] }),
      apiKeyArgs: ["login", "{provider}", "--api-key"],
      args: ["login", "{provider}", "last"],
    },
  },
  async check({ env }) {
    return existsSync(join(env.HOME, "agent"))
      ? { state: "ready", version: "1" }
      : { state: "missing", version: null, message: "Install first." };
  },
};

export function heldRelease() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((reply) => {
    resolve = reply;
  });
  return { promise, resolve };
}
