import { maxMcpServers, type McpServer } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMachinesStore } from "../machines/context";
import { validMachine } from "../desktop/server";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import {
  SourceProvider,
  useSource,
  useSourceState,
  useConnection,
  type SessionSource,
} from "../sessions/data";
import { SettingsPageBody, SettingsGroup } from "../settings/SettingsGroup";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { Actions, type Selection } from "./Actions";
import { credentialLabel, credentials, signInProblem } from "./Credentials";
import { definition } from "./definition";
import { Offers } from "./Offers";
import { Review, Text, headerRules } from "./Review";
import { stale, uncertain, unsupported, type Action, type Directory, type Target } from "./source";

export function McpPage() {
  const root = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const fallback = connection.source === "server" ? connection.state.machine : "local";
  const machines = root.forMachine
    ? (state?.machines ?? [])
    : fallback
      ? [
          {
            id: fallback,
            name:
              connection.source === "server" ? (connection.machine ?? fallback) : "This computer",
          },
        ]
      : [];
  const [chosen, choose] = useState<string | null>(null);
  const id = chosen ?? state?.filter ?? machines[0]?.id;
  const machine = machines.find((row) => row.id === id);
  const source = id && validMachine(id) ? (root.forMachine?.(id) ?? root) : null;
  return (
    <SettingsPageBody>
      <div className="flex items-center gap-3">
        Machine{" "}
        <Select
          aria-label="MCP machine"
          items={machines.map((row) => ({ value: row.id, label: row.name }))}
          value={machine?.id ?? null}
          onValueChange={choose}
        />
      </div>
      {source && machine ? (
        <SourceProvider source={source}>
          <Machine key={source.routeKey ?? id} id={machine.id} name={machine.name} />
        </SourceProvider>
      ) : (
        <p>{state ? "Choose a connected machine." : "Loading machines…"}</p>
      )}
    </SettingsPageBody>
  );
}

function Machine({ name, id }: { name: string; id: string }) {
  const source = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const machines = useMachinesStore();
  if (connection.source === "server") {
    if (connection.tooOld) return <p>Update this machine's server.</p>;
    if (connection.state.state !== "connected" || !connection.live) {
      const loading =
        connection.state.state === "connecting" || connection.state.state === "connected";
      return (
        <div role="status">
          {connection.syncFailed
            ? "Directory sync failed."
            : loading
              ? "Loading directory…"
              : "Disconnected. Check this machine’s connection."}{" "}
          <Button
            onClick={() => {
              const machine = machines?.get().machines.find((row) => row.id === id);
              if (machines && machine && !machine.active) machines.desktop.connect(id);
              else if (machines?.sample) machines.desktop.retry(id);
              else source.retryConnection();
            }}
          >
            Retry
          </Button>
        </div>
      );
    }
  }
  if (!state) return <p>Loading directory…</p>;
  if (!state.mcp || !source.changeMcp) return <p>Update this machine’s server.</p>;
  return (
    <Servers
      key={
        connection.source === "server" && connection.state.state === "connected"
          ? connection.state.connection
          : "sample"
      }
      name={name}
      id={id}
      target={{ connection, directory: state.mcp }}
    />
  );
}

function changes() {
  const pending = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;
  function set(key: string, busy: boolean) {
    if (busy) pending.add(key);
    else pending.delete(key);
    version++;
    for (const listener of listeners) listener();
  }
  return {
    pending,
    lost: new WeakSet<Directory>(),
    unsupported: new Map<Action["method"], number | "sample">(),
    set,
    read: () => version,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
const stores = new WeakMap<SessionSource, ReturnType<typeof changes>>();
const statuses = {
  ok: "OK",
  "needs-secret": "Needs a credential",
  "needs-sign-in": "Needs sign-in",
};

function Servers({ name, id, target }: { name: string; id: string; target: Target }) {
  const source = useSource();
  const state = useSourceState()!;
  const store = stores.get(source) ?? changes();
  stores.set(source, store);
  useSyncExternalStore(store.subscribe, store.read, store.read);
  useListAgentsWhenShown(source, "mcp");
  const { list, reload } = useAgentList(source);
  const projects = state.projects.filter((p) => !source.forMachine || p.machine === id);
  const agents = list.status === "listed" ? list.agents : [];
  const connection =
    target.connection.source === "server" && target.connection.state.state === "connected"
      ? target.connection.state.connection
      : "sample";
  const waiting = store.lost.has(target.directory);
  const blocked = (method: Action["method"]) => store.unsupported.get(method) === connection;
  const [notice, show] = useState("");
  const [current, select] = useState<{
    selection: Selection;
    target: Target;
    opener: HTMLElement | null;
    machine: string;
    scope: string;
  } | null>(null);
  const alive = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { servers, switches } = target.directory;
  function scope(selection: Selection) {
    if (selection.kind !== "offer" || selection.offer.change.method !== "mcp.setSwitch") return "";
    const p = selection.offer.change.params;
    return (
      JSON.stringify((p.scope === "project" ? projects : agents).find((row) => row.id === p.id)) ??
      ""
    );
  }
  function open(selection: Selection) {
    if (waiting) return;
    show("");
    select({
      selection,
      target,
      opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      machine: name,
      scope: scope(selection),
    });
  }
  function conflict() {
    if (!current) return false;
    if (waiting) return true;
    const { selection } = current;
    if (
      name !== current.machine ||
      source.getConnection() !== current.target.connection ||
      current.scope !== scope(selection)
    )
      return true;
    const old = selection.row;
    if (!old) return target.directory !== current.target.directory;
    const row = servers.find((s) => s.id === old.id);
    if (!row) return true;
    if (selection.kind === "signIn" && store.pending.has(old.id))
      return (
        JSON.stringify(definition(row)) !== JSON.stringify(definition(old)) ||
        row.createdAt !== old.createdAt
      );
    const rules = (all: Target) => all.directory.switches.filter((s) => s.server === old.id);
    return (
      JSON.stringify(row) !== JSON.stringify(old) ||
      JSON.stringify(rules(target)) !== JSON.stringify(rules(current.target))
    );
  }
  function markUncertain() {
    const directory = source.getState()?.mcp;
    if (directory && source.getConnection() === target.connection) store.lost.add(directory);
  }
  async function run(action: Action, signal: AbortSignal) {
    const key = current?.selection.row?.id ?? "";
    if (
      !current ||
      !alive.current ||
      conflict() ||
      source.getState()?.mcp !== target.directory ||
      !source.changeMcp ||
      store.pending.has(key)
    )
      return stale;
    if (blocked(action.method)) return unsupported;
    store.set(key, true);
    try {
      const result = await source.changeMcp(target, action);
      if (!result.ok && result.failure.code === "uncertain") markUncertain();
      if (!alive.current || source.getConnection() !== target.connection || signal.aborted)
        return stale;
      if (result.ok) {
        show(
          action.method === "signIn"
            ? "Sign-in complete."
            : "Change saved. Status follows directory sync.",
        );
        return;
      }
      const { code, message } = result.failure;
      if (code === "uncertain") return;
      if (code === "unknown_method") {
        store.unsupported.set(action.method, connection);
        show(message);
        return;
      }
      return message;
    } catch {
      markUncertain();
      return;
    } finally {
      store.set(key, false);
    }
  }
  function disabled(key: string, method: Action["method"]) {
    return waiting || store.pending.has(key) || blocked(method);
  }
  function server(row: McpServer) {
    const { name, id, transport: t } = row;
    const problem = signInProblem(t);
    return (
      <div
        key={id}
        role="group"
        aria-label={name}
        className="flex flex-col gap-3 p-3.5 text-small wrap-anywhere"
      >
        <div className="flex flex-wrap items-center gap-2">
          <strong className="text-ui">{name}</strong>
          <Badge>{statuses[row.status]}</Badge>
          {store.pending.has(id) && <span role="status">Pending…</span>}
          <Button
            className="ml-auto"
            aria-label={"Edit " + name}
            disabled={disabled(id, "mcp.update")}
            onClick={() => open({ kind: "edit", row })}
          >
            Edit
          </Button>
          <Button
            aria-label={"Remove " + name}
            disabled={disabled(id, "mcp.remove")}
            onClick={() => open({ kind: "remove", row })}
          >
            Remove
          </Button>
        </div>
        <Review value={definition(row)} />
        {t.kind === "http" && (
          <details>
            <summary className="cursor-pointer">Header restrictions</summary>
            {headerRules}
          </details>
        )}
        {credentials(row).map(({ key, set }) => {
          const label = set ? "Replace" : "Set";
          const credential = credentialLabel(key);
          return (
            <div key={key.kind + key.name} className="flex flex-wrap items-center gap-2">
              <Text value={credential} />
              <span>{set ? "Saved" : "Not set"}</span>
              <Button
                aria-label={label + " " + credential + " for " + name}
                disabled={disabled(id, "mcp.setSecret")}
                onClick={() => open({ kind: "set", row, credential: key })}
              >
                {label}
              </Button>
              <Button
                aria-label={"Clear " + credential + " for " + name}
                disabled={disabled(id, "mcp.setSecret")}
                onClick={() => open({ kind: "clear", row, credential: key })}
              >
                Clear
              </Button>
            </div>
          );
        })}
        {t.kind === "http" && t.auth === "oauth" && (
          <div className="flex flex-wrap items-center gap-2">
            {problem || !source.canSignInMcp ? (
              <span>{problem ?? "Update the desktop app to sign in."}</span>
            ) : (
              <Button
                aria-label={"Sign in to " + name}
                disabled={disabled(id, "signIn")}
                onClick={() => open({ kind: "signIn", row })}
              >
                Sign in
              </Button>
            )}
            <Button
              aria-label={"Sign out of " + name}
              disabled={disabled(id, "mcp.signOut")}
              onClick={() => open({ kind: "signOut", row })}
            >
              Sign out
            </Button>
          </div>
        )}
        <Offers
          server={row}
          projects={projects}
          agents={agents}
          switches={switches}
          disabled={(method) => disabled(id, method)}
          review={(offer) => open({ kind: "offer", offer, row })}
        />
      </div>
    );
  }
  return (
    <>
      <div className="flex items-start gap-3">
        <div className="flex-1 text-small text-muted">
          Sign in once on <Text value={name} /> for all agents. OK does not guarantee reachability
          or an agent’s grant. Additions, renames and newly enabled offers wait for the next agent
          open. Removal, transport changes and lost eligibility can withdraw access immediately.
        </div>
        <Button
          variant="primary"
          disabled={disabled("", "mcp.add") || servers.length >= maxMcpServers}
          onClick={() => open({ kind: "edit" })}
        >
          Add server
        </Button>
      </div>
      {servers.length >= maxMcpServers && (
        <p>50 servers saved. Remove one before adding another.</p>
      )}
      {list.status === "loading" && <p>Loading agents…</p>}
      {list.status === "failed" && (
        <p role="alert">
          <Text value={list.message} /> <Button onClick={reload}>Retry agents</Button>
        </p>
      )}
      {store.pending.has("") && <p role="status">Adding server…</p>}
      {(notice || waiting) && (
        <p role="status">
          <Text value={waiting ? uncertain : notice} />
          {waiting && source.reloadDirectory && (
            <Button onClick={source.reloadDirectory}>Reload directory</Button>
          )}
        </p>
      )}
      <SettingsGroup title={"Configured MCP servers (" + servers.length + ")"}>
        {servers.length ? servers.map(server) : <p className="p-3">No servers configured.</p>}
      </SettingsGroup>
      {current && (
        <Actions
          selection={current.selection}
          machine={current.machine}
          conflict={conflict()}
          close={() => select(null)}
          opener={current.opener}
          run={run}
        />
      )}
    </>
  );
}
