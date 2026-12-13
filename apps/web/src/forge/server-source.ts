import { errorCode, type Params, type Result } from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import type { ForgeSource, Read } from "./source";

export function createForgeServerSource(server: DesktopServer, project: string): ForgeSource {
  const target = { project };
  async function read<M extends `forge.${Read}`>(
    method: M,
    params: Params<M>,
  ): Promise<Outcome<Result<M>>> {
    const timeoutMs = method === "forge.log" || method === "forge.logSearch" ? 135000 : 45000;
    const reply = await server.request(method, params, { timeoutMs });
    if (reply.outcome === "result") return ok(reply.result);
    if (reply.outcome === "failure") return failed(appFailures[reply.reason]);
    return failed(
      reply.code === errorCode.unknownMethod
        ? "This server cannot show the forge yet. Update the server."
        : reply.message,
      reply.code,
    );
  }
  return {
    account: (p) => read("forge.account", { ...p, forge: "github" }),
    issues: (p) => read("forge.issues", { ...p, target }),
    issue: (p) => read("forge.issue", { ...p, target }),
    pullRequests: (p) => read("forge.pullRequests", { ...p, target }),
    pullRequest: (p) => read("forge.pullRequest", { ...p, target }),
    comments: (p) => read("forge.comments", { ...p, target }),
    comment: (p) => read("forge.comment", { ...p, target }),
    choices: (p) => read("forge.choices", { ...p, target }),
    changedFiles: (p) => read("forge.changedFiles", { ...p, target }),
    fileDiff: (p) => read("forge.fileDiff", { ...p, target }),
    startText: (p) => read("forge.startText", { ...p, target }),
    runs: (p) => read("forge.runs", { ...p, target }),
    run: (p) => read("forge.run", { ...p, target }),
    log: (p) => read("forge.log", { ...p, target }),
    logSearch: (p) => read("forge.logSearch", { ...p, target }),
  };
}
