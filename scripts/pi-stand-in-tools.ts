import { createHash } from "node:crypto";
import type register from "../apps/server/src/pi-extension.ts";
import type { FakeTools } from "../apps/server/src/fake-tool-scripts.ts";

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export async function loadExtension(path: string, scenario: string) {
  let access: { url: string; token: string } | undefined;
  const extension = (await import(path)) as { default: typeof register };
  extension.default({
    getActiveTools: () => [],
    on() {},
    registerMcpServer(name, { url, headers }) {
      if (name === "occupied" || scenario === "tools-refused") throw new Error("Refused");
      const token = headers.Authorization.slice(7);
      if (JSON.stringify([process.argv, process.env]).includes(token)) process.exit(1);
      if (name === "whaleshark") access = { url, token };
      else if (!access || access.token !== token || !url.startsWith(access.url + "/s/"))
        throw new Error("Invalid relay");
    },
  });
  return access;
}

export async function playTools(
  tools: FakeTools,
  script: string,
  report: (name: string, args: Record<string, unknown>, text: string, failed: boolean) => void,
) {
  async function call(name: string, args: Record<string, unknown>) {
    const result = await tools.call(name, args, { redacted: name === "ask_for_secret" });
    const failed = result.kind === "failed" || result.isError;
    report("mcp__whaleshark__" + name, args, result.text, failed);
    return failed ? undefined : result.text;
  }
  if (script === "mcp-message") return call("show_message", { text: "tools check" });
  if (script === "mcp-hold") return call("keep_working", { reason: "check", minutes: 1 });
  const name = "ask_for_secret";
  const changed = (await tools.names()).includes(name) ? undefined : tools.listChanged();
  await call("find_tools", { query: name });
  await changed;
  if (!(await tools.names()).includes(name)) throw new Error("Tool not loaded");
  const secret = await call(name, { label: "check" });
  if (secret !== undefined) return script === "mcp-length" ? String(secret.length) : digest(secret);
}
