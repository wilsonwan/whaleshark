import {
  maxMcpServers,
  maxMcpSwitches,
  methods,
  type Result,
  type McpDefinition,
  type McpServer,
} from "@whaleshark/protocol";
import type { SessionSource } from "../sessions/data";
import { failed, ok } from "../sessions/project-actions";
import { definition, fits, origin } from "./definition";
import { stale, type Directory, type Dispatch } from "./source";

function listed(id: string, def: McpDefinition, old?: McpServer): McpServer {
  const t = def.transport,
    before = old?.transport;
  const saved = before?.kind === "command" ? before.secretEnv : before?.secretHeaders;
  const mark = (name: string) => ({
    name,
    set: before?.kind === t.kind && !!saved?.find((s) => s.name === name)?.set,
  });
  const same =
    t.kind === "http" &&
    before?.kind === "http" &&
    t.auth === before.auth &&
    t.url === before.url &&
    t.clientId === before.clientId;
  const transport =
    t.kind === "command"
      ? { ...t, secretEnv: t.secretEnv.map(mark) }
      : {
          ...t,
          secretHeaders: t.secretHeaders.map(mark),
          ...(t.clientId && { clientSecretSet: same && !!before.clientSecretSet }),
        };
  return {
    ...def,
    id,
    createdAt: old?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    transport,
    status: same && old ? old.status : "ok",
  };
}

export function sampleDirectory(project?: string): Directory {
  const command = listed("docs", {
    name: "docs",
    enabled: false,
    transport: {
      kind: "command",
      command: "sample-docs",
      args: ["--local"],
      env: {},
      secretEnv: ["KEY"],
    },
  });
  const http = listed("tasks", {
    name: "tasks",
    enabled: true,
    transport: {
      kind: "http",
      url: "https://localhost/tasks",
      headers: {},
      secretHeaders: [],
      auth: "oauth",
    },
  });
  return {
    servers: [
      { ...command, status: "needs-secret" },
      { ...http, status: "needs-sign-in" },
    ],
    switches: project ? [{ server: "docs", scope: "project", id: project, on: true }] : [],
  };
}

export function mockMcp(read: () => Directory, publish: (next: Directory) => void): Dispatch {
  const signed = new Set<string>();
  let next = 0;
  return async ({ directory }, action) => {
    if (read() !== directory) return failed(stale);
    if (
      action.method !== "signIn" &&
      !methods[action.method].params.safeParse(action.params).success
    )
      return failed("Invalid settings.");
    const { servers, switches } = directory;
    const id =
      action.method === "signIn"
        ? action.server
        : action.method === "mcp.add"
          ? "sample-" + ++next
          : "server" in action.params
            ? action.params.server
            : action.params.id;
    const old = servers.find((row) => row.id === id);
    if (action.method !== "mcp.add" && !old) return failed(stale);
    let row = old;
    switch (action.method) {
      case "mcp.remove":
        signed.delete(id);
        publish({
          servers: servers.filter((s) => s.id !== id),
          switches: switches.filter((s) => s.server !== id),
        });
        return ok(undefined);
      case "mcp.setSwitch": {
        const { server, id: key, scope, on } = action.params;
        const rest = switches.filter(
          (s) => s.server !== server || s.id !== key || s.scope !== scope,
        );
        if (on !== null) rest.push({ server, id: key, scope, on });
        if (rest.length > maxMcpSwitches) return failed("Reset an override to Default first.");
        publish({ servers, switches: rest });
        return ok(undefined);
      }
      case "mcp.add":
      case "mcp.update": {
        const def =
          action.method === "mcp.add" ? action.params : { ...definition(old!), ...action.params };
        if (servers.some((s) => s.name === def.name && s.id !== id))
          return failed("Choose a different server name.");
        if (!old && servers.length >= maxMcpServers) return failed("Remove a server first.");
        if (!fits(def, old)) return failed("Reduce the definition to 64 KiB.");
        const t = def.transport,
          before = old?.transport;
        if (
          t.kind === "http" &&
          before?.kind === "http" &&
          origin(t.url) !== origin(before.url) &&
          before.secretHeaders.some((s) => s.set && t.secretHeaders.includes(s.name))
        )
          return failed("Clear retained headers before changing origin.");
        if (
          t.kind !== "http" ||
          before?.kind !== "http" ||
          t.url !== before.url ||
          t.auth !== before.auth ||
          t.clientId !== before.clientId
        )
          signed.delete(id);
        row = listed(id, def, old);
        break;
      }
      case "mcp.setSecret": {
        const { name, value, kind } = action.params;
        const t = old!.transport;
        const mark = (s: { name: string; set: boolean }) =>
          s.name === name ? { name, set: value !== null } : s;
        if (kind === "oauth") signed.delete(id);
        row = {
          ...old!,
          transport:
            t.kind === "command"
              ? { ...t, secretEnv: t.secretEnv.map(mark) }
              : kind === "oauth"
                ? { ...t, clientSecretSet: value !== null }
                : { ...t, secretHeaders: t.secretHeaders.map(mark) },
        };
        break;
      }
      case "signIn":
        action.progress("waiting");
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1500);
          action.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        if (action.signal.aborted || read() !== directory) return failed("Sign-in cancelled.");
        signed.add(id);
        break;
      case "mcp.signOut":
        signed.delete(id);
        break;
    }
    if (!row) return failed(stale);
    const t = row.transport;
    const missing = (t.kind === "command" ? t.secretEnv : t.secretHeaders).some((s) => !s.set);
    const saved: McpServer = {
      ...row,
      status: missing
        ? "needs-secret"
        : t.kind === "http" && t.auth === "oauth" && !signed.has(id)
          ? "needs-sign-in"
          : "ok",
    };
    publish({
      servers: old ? servers.map((s) => (s.id === id ? saved : s)) : [...servers, saved],
      switches,
    });
    return ok(undefined);
  };
}

export function mockDiscovery(
  read: () => Directory,
  publish: (next: Directory) => void,
  exists: (id: string) => boolean,
): Pick<SessionSource, "scanMcp" | "importMcp" | "repoMcp"> {
  const sample = listed("sample-import", {
    name: "notes",
    enabled: false,
    transport: {
      kind: "command",
      command: "sample-notes",
      args: ["--local"],
      env: {},
      secretEnv: ["KEY"],
    },
  });
  const { name, transport } = sample;
  let scan = 0;
  let expires = 0;
  return {
    async scanMcp({ directory }) {
      if (read() !== directory) return failed(stale);
      expires = Date.now() + 600000;
      return ok({
        found: [{ agent: "sample", file: "sample.json", id: String(++scan), name, transport }],
      });
    },
    async importMcp({ directory }, found) {
      if (read() !== directory || !methods["mcp.importServers"].params.safeParse({ found }).success)
        return failed(stale);
      const servers: Result<"mcp.importServers">["servers"] = [];
      for (const id of found) {
        if (id !== String(scan) || Date.now() >= expires) servers.push({ id, error: "not_found" });
        else if (directory.servers.some((s) => s.name === name))
          servers.push({ id, error: "conflict" });
        else if (directory.servers.length >= maxMcpServers)
          servers.push({ id, error: "limit_reached" });
        else {
          const server: McpServer = {
            ...sample,
            status: "needs-secret",
            id: "sample-import-" + scan,
          };
          publish({ ...directory, servers: [...directory.servers, server] });
          servers.push({ id, server });
        }
      }
      return ok({ servers });
    },
    async repoMcp({ directory }, project) {
      if (read() !== directory || !exists(project)) return failed(stale);
      return ok({ files: [{ file: ".mcp.json", servers: [{ name: "repo-notes", transport }] }] });
    },
  };
}
