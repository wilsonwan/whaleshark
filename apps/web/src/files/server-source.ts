import {
  linkedFileReadFeature,
  isLinkedFilePath,
  errorCode,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions";
import { validPath, validQuery, type FilesSource } from "./source";

export function createFilesServerSource(server: DesktopServer): FilesSource {
  async function call<
    M extends
      | "files.readLinked"
      | "files.list"
      | "files.read"
      | "files.find"
      | "files.search"
      | "files.locate",
  >(method: M, params: Params<M>, connection?: number): Promise<Outcome<Result<M>>> {
    if (
      method !== "files.readLinked" &&
      "path" in params &&
      params.path !== undefined &&
      !validPath(params.path)
    )
      return failed("Choose a path inside the working folder.", errorCode.invalidParams);
    const reply = await server.request(
      method,
      params,
      connection === undefined ? undefined : { connection },
    );
    if (reply.outcome === "result") return ok(reply.result);
    if (reply.outcome === "failure") return failed(appFailures[reply.reason]);
    return failed(
      reply.code === errorCode.unknownMethod
        ? "The server is too old to show files."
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
    read: async (session, path, offset, known, linkedItem) => {
      if (linkedItem) {
        const now = await server.getState();
        if (now.state !== "connected") return failed("Not connected.");
        if (!now.features.includes(linkedFileReadFeature) || !isLinkedFilePath(path))
          return failed("This file is unavailable.");
        return call(
          "files.readLinked",
          { session, item: linkedItem, path, offset, ...(known === undefined ? {} : { known }) },
          now.connection,
        );
      }
      return call("files.read", {
        target: { session },
        path,
        offset,
        ...(known === undefined ? {} : { known }),
      });
    },
    find: (session, query, refresh) =>
      call("files.find", { target: { session }, query, ...(refresh && { refresh }) }),
    locate: async (session, names) => {
      const reply = await call("files.locate", { target: { session }, names });
      return reply.ok ? ok(reply.value.paths) : reply;
    },
    search: async (session, query, options, path) =>
      validQuery(query)
        ? call("files.search", { ...folder(session, path), query, ...options })
        : failed("Invalid search query.", errorCode.invalidParams),
  };
}
