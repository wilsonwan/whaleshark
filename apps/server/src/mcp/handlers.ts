import { errorCode, type Result } from "@whaleshark/protocol";
import type { AgentAdapter } from "../adapter.ts";
import type { Files } from "../files-methods.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers, ServerParts } from "../methods.ts";
import type { Projects } from "../projects.ts";
import type { SessionClock } from "../timeline.ts";
import { parseConfiguration, preview } from "./configuration.ts";
import { Imports } from "./imports.ts";
import { McpApps } from "./apps.ts";
import { McpList } from "./list.ts";

export async function repoFiles(
  reader: Pick<Files, "read">,
  project: string,
  adapters: readonly AgentAdapter[],
  platform?: NodeJS.Platform,
): Promise<Result<"mcp.repoFiles">> {
  const names = new Set([
    ".mcp.json",
    ...adapters.flatMap((adapter) => adapter.projectMcpFiles?.() ?? []),
  ]);
  const files: Result<"mcp.repoFiles">["files"] = [];
  for (const file of names) {
    if (!/^[^/\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{1,255}$/u.test(file) || file === "." || file === "..")
      continue;
    try {
      const page = await reader.read({ target: { project }, path: file, offset: 0 }, 256 * 1024);
      if (page.content.kind !== "text" || Buffer.byteLength(page.content.text) !== page.size)
        throw new Error("Incomplete MCP text.");
      const config = parseConfiguration(page.content.text, platform);
      files.push(
        "reason" in config
          ? { file, reason: config.reason }
          : { file, servers: config.servers.map(preview) },
      );
    } catch (error) {
      if (error instanceof MethodError && error.code === errorCode.notFound) continue;
      if (error instanceof MethodError && error.code === errorCode.outsideFolder) throw error;
      files.push({ file, reason: "Expected a readable MCP JSON file of at most 256 KiB." });
    }
  }
  return { files };
}

type McpHandlers = Pick<Handlers, Extract<keyof Handlers, `mcp.${string}`>>;

export function createMcpHandlers(
  parts: ServerParts,
  projects: Projects,
  files: Files,
  adapters: readonly AgentAdapter[],
  clock: SessionClock,
) {
  const apps = new McpApps();
  const list = new McpList(parts, clock);
  const stopPrune = list.startPruning(clock, parts.fail);
  parts.onStop(async () => {
    list.oauth.stop();
    stopPrune();
  });
  const imports = new Imports(parts.home, adapters, () => clock.now(), parts.platform);
  function checkProject(id: string) {
    if (!projects.get(id)) throw new MethodError(errorCode.notFound, "No folder has this id.");
  }
  const handlers: McpHandlers = {
    "mcp.app": (params) => apps.request(params),
    "mcp.signInStart": (params, call) => list.oauth.start(params, call.transfers),
    "mcp.signInFinish": (params, call) => list.oauth.finish(params, call.transfers),
    "mcp.signInCancel": ({ server }, call) => list.oauth.cancel(server, call.transfers),
    "mcp.signOut": ({ server }) => list.oauth.signOut(server),
    "mcp.add": (params) => ({ server: list.add(params) }),
    "mcp.update": (params) => ({ server: list.update(params) }),
    "mcp.remove": ({ id }) => {
      list.remove(id);
      return {};
    },
    "mcp.setSecret": (params) => {
      list.setSecret(params);
      return {};
    },
    "mcp.setSwitch": (params) => {
      if (params.scope === "project") checkProject(params.id);
      else if (!adapters.some((adapter) => adapter.id === params.id))
        throw new MethodError(errorCode.notFound, "No agent has this id.");
      list.setSwitch(params);
      return {};
    },
    "mcp.scanImports": () => imports.scan(),
    "mcp.importServers": ({ found }) => imports.import(found, list),
    "mcp.repoFiles": ({ project }) => {
      checkProject(project);
      return repoFiles(files, project, adapters, parts.platform);
    },
  };
  return { apps, list, handlers, refresh: () => list.refresh() };
}
