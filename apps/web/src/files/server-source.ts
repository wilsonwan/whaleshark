import { errorCode, type Params, type Result } from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import { validPath, validQuery, type FilesSource } from "./source";

export function createFilesServerSource(server: DesktopServer): FilesSource {
  async function call<M extends "files.list" | "files.read" | "files.search">(
    method: M,
    params: Params<M>,
  ): Promise<Outcome<Result<M>>> {
    if (params.path !== undefined && !validPath(params.path))
      return failed("Choose a path inside the working folder.", errorCode.invalidParams);
    const reply = await server.request(method, params);
    if (reply.outcome === "result") return ok(reply.result);
    if (reply.outcome === "failure") return failed(appFailures[reply.reason]);
    return failed(
      reply.code === errorCode.unknownMethod
        ? "This server cannot show files yet. Update the server."
        : reply.message,
      reply.code,
    );
  }

  const folder = (session: string, path?: string) => ({
    target: { session },
    ...(path ? { path } : {}),
  });
  return {
    list: (session, path) => call("files.list", folder(session, path)),
    read: (session, path, offset, known) =>
      call("files.read", {
        target: { session },
        path,
        offset,
        ...(known === undefined ? {} : { known }),
      }),
    search: async (session, query, options, path) =>
      validQuery(query)
        ? call("files.search", { ...folder(session, path), query, ...options })
        : failed("Invalid search query.", errorCode.invalidParams),
  };
}
