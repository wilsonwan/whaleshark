import { HubList } from "./HubList";
import { useHubNow } from "../hub";
import { useOrderedFolders } from "../folder-pins";
import { addedLine, savedLine, useChanges, markLost } from "./changes";
import { Transfers } from "./Transfers";
import { maxMcpServers, type McpServer } from "@whaleshark/protocol";
import { ChevronRight, Plus } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMachinesStore } from "../machines/context";
import { inSentence, useMachineName } from "../machines/name";
import { validMachine } from "../desktop/server";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import { useSource, useSourceState, useConnection } from "../sessions";
import { SettingsPageBody, SettingsGroup } from "../settings/SettingsGroup";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { Actions, type Selection } from "./Actions";
import { credentialLabel, credentials, signInProblem } from "./Credentials";
import { definition } from "./definition";
import { Offers } from "./Offers";
import { HubServers, MovedLine, RanForOthers, SharedFromHere } from "./OnHub";
import { useHubPlace, useMcpHistory, type HubAdd, type LocalAdd } from "./place";
import { Review, Text } from "./Review";
import { stale, uncertain, unsupported, type Action, type Target } from "./source";
import { ToHub } from "./ToHub";
import { forgetUnfinishedServer } from "./unfinished";
import { TooOld } from "../connection";

export function McpPage() {
  const source = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const name = useMachineName();
  const connected = connection.source === "server" ? connection.state.machine : "local";
  const id = source.machineId ?? connected;
  const hub = useHubNow();
  if (hub?.used)
    return (
      <SettingsPageBody>
        <HubList
          key={hub.used}
          render={(row, local) => <Machine id={row.id} name={row.name} local={local} />}
        />
      </SettingsPageBody>
    );
  const exists = !source.forMachine || state?.machines.some((machine) => machine.id === id);
  return (
    <SettingsPageBody>
      {id && validMachine(id) && exists ? (
        <Machine key={source.routeKey ?? id} id={id} name={name ?? id} />
      ) : (
        <p>{state ? "Choose a connection that is on." : "Loading connections…"}</p>
      )}
    </SettingsPageBody>
  );
}

function OldServer({ name, id }: { name: string; id: string }) {
  return (
    <TooOld machine={id}>
      The server on {inSentence(name)} is too old to give its agents extra tools.
    </TooOld>
  );
}

function Machine({ name, id, local = false }: { local?: boolean; name: string; id: string }) {
  const source = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const machines = useMachinesStore();
  if (connection.source === "server") {
    if (connection.tooOld) return <OldServer name={name} id={id} />;
    if (connection.state.state !== "connected" || !connection.live) {
      const loading =
        connection.state.state === "connecting" || connection.state.state === "connected";
      return (
        <div role="status">
          {connection.syncFailed
            ? "Could not read the servers."
            : loading
              ? "Loading servers…"
              : `Disconnected from ${inSentence(name)}.`}{" "}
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
  if (!state) return <p>Loading servers…</p>;
  if (!state.mcp || !source.changeMcp) return <OldServer name={name} id={id} />;
  return (
    <Servers
      key={
        connection.source === "server" && connection.state.state === "connected"
          ? connection.state.connection
          : "sample"
      }
      local={local}
      name={name}
      id={id}
      target={{ connection, directory: state.mcp }}
    />
  );
}

function ServerRow({
  row,
  machine,
  pending,
  disabled,
  open,
  offers,
  access,
  moved,
  isShared,
}: {
  row: McpServer;
  machine: string;
  pending: boolean;
  disabled: (method: Action["method"]) => boolean;
  open: (selection: Selection) => void;
  offers: ReactNode;
  access: string;
  moved: ReactNode;
  /** Whether it runs on the hub for other computers, too. */
  isShared: boolean;
}) {
  const source = useSource();
  const [expanded, expand] = useState(false);
  const details = useId();
  const { name, transport: t, status } = row;
  const keys = credentials(row);
  const missing = status === "needs-secret" ? keys.find((entry) => !entry.set)?.key : undefined;
  const signsIn = t.kind === "http" && t.auth === "oauth";
  const problem = signsIn
    ? (signInProblem(t) ?? (source.canSignInMcp ? undefined : "Update the desktop app to sign in."))
    : undefined;
  const signedOut = status === "needs-sign-in";
  const signIn = (
    <Button
      variant={signedOut ? "primary" : "default"}
      aria-label={"Sign in to " + name}
      disabled={disabled("signIn")}
      onClick={() => open({ kind: "signIn", row })}
    >
      Sign in
    </Button>
  );
  return (
    <div role="group" aria-label={name} className="flex flex-col wrap-anywhere">
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 px-3.5 py-1.5">
        <button
          type="button"
          id={isShared ? `shared-mcp-${row.id}` : undefined}
          aria-expanded={expanded}
          aria-controls={details}
          className="flex min-h-9 min-w-40 flex-1 items-center gap-2 text-left"
          onClick={() => expand(!expanded)}
        >
          <ChevronRight
            aria-hidden
            className={cx(
              "size-4 shrink-0 text-muted transition-transform",
              expanded && "rotate-90",
            )}
          />
          <span className="flex min-w-0 flex-col">
            <span className="flex items-center gap-2 text-ui">
              {name}
              {isShared && <Badge>For other computers too</Badge>}
            </span>
            <span className="text-small text-muted">
              {t.kind === "command" ? (
                <>
                  Runs <Revealed controls ignorables text={[t.command, ...t.args].join(" ")} /> on{" "}
                  <Revealed controls ignorables text={inSentence(machine)} />
                </>
              ) : (
                <Revealed controls ignorables text={t.url} />
              )}
            </span>
            {t.kind === "command" && (
              <span className="text-small text-muted">
                <Revealed text={access} />
                {t.secretEnv.map((key) => ` · ${key.name} ${key.set ? "set" : "not set"}`)}
              </span>
            )}
          </span>
        </button>
        <div className="flex items-center gap-3 empty:hidden">
          {pending && <span role="status">Saving…</span>}
          {status !== "ok" && (
            <span className="text-ui text-appr-badge-fg">
              {signedOut ? "Signed out" : "Needs a key"}
            </span>
          )}
          {missing && (
            <Button
              variant="primary"
              aria-label={"Add the key for " + name}
              disabled={disabled("mcp.setSecret")}
              onClick={() => open({ kind: "set", row, credential: missing })}
            >
              Add the key
            </Button>
          )}
          {signedOut && !problem && signIn}
        </div>
      </div>
      {expanded && (
        <div id={details} className="flex flex-col gap-3 pr-3.5 pb-3.5 pl-9.5 text-small">
          <Review value={definition(row)} />
          {keys.map(({ key, set }) => {
            const label = set ? "Replace" : "Set";
            const credential = credentialLabel(key);
            return (
              <div key={key.kind + key.name} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  <Text value={credential} /> · {set ? "Saved" : "Not set"}
                </span>
                <Button
                  size="small"
                  aria-label={label + " " + credential + " for " + name}
                  disabled={disabled("mcp.setSecret")}
                  onClick={() => open({ kind: "set", row, credential: key })}
                >
                  {label}
                </Button>
                <Button
                  size="small"
                  aria-label={"Clear " + credential + " for " + name}
                  disabled={disabled("mcp.setSecret")}
                  onClick={() => open({ kind: "clear", row, credential: key })}
                >
                  Clear
                </Button>
              </div>
            );
          })}
          {offers}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              aria-label={"Edit " + name}
              disabled={disabled("mcp.update")}
              onClick={() => open({ kind: "edit", row })}
            >
              Edit
            </Button>
            {signsIn && !signedOut && !problem && signIn}
            {signsIn && (
              <Button
                aria-label={"Sign out of " + name}
                disabled={disabled("mcp.signOut")}
                onClick={() => open({ kind: "signOut", row })}
              >
                Sign out
              </Button>
            )}
            <Button
              aria-label={"Remove " + name}
              disabled={disabled("mcp.remove")}
              onClick={() => open({ kind: "remove", row })}
            >
              Remove
            </Button>
          </div>
        </div>
      )}
      {moved}
      {problem && status !== "ok" && <p className="pr-3.5 pb-2 pl-9.5 text-small">{problem}</p>}
    </div>
  );
}

function Servers({
  name,
  id,
  target,
  local,
}: {
  local: boolean;
  name: string;
  id: string;
  target: Target;
}) {
  const source = useSource();
  const state = useOrderedFolders()!;
  const store = useChanges();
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
  const place = useHubPlace(id, name);
  const history = useMcpHistory(id);
  const [expanded, expand] = useState(false);
  const [toHub, sendToHub] = useState<McpServer>();
  const canUseHub = place !== undefined && place.problem === undefined;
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
  async function addToHub({ method, params }: HubAdd) {
    const answer = await place?.change(place.hub.id, method, params);
    if (answer && !("message" in answer)) forgetUnfinishedServer(source);
    if (!alive.current || !answer) return stale;
    if ("message" in answer) return answer.message;
    show(params.enabled ? "Added on the hub. Switched on." : addedLine(false, "Added on the hub."));
    return undefined;
  }
  async function run(action: Action | HubAdd | LocalAdd, signal: AbortSignal) {
    if (action.method === "local") {
      const { computer, params } = action;
      const to = source.forMachine?.(computer.id);
      if (!to?.changeMcp || !computer.mcp || !state.machines.includes(computer) || !canUseHub)
        return stale;
      const result = await to.changeMcp(
        { connection: computer.connection, directory: computer.mcp },
        { method: "mcp.add", params },
      );
      if (!result.ok) return result.failure.message;
      forgetUnfinishedServer(source);
      show(addedLine(params.enabled, `Added only on ${computer.name}.`));
      return;
    }
    if (action.method === "hub.mcpAdd") return addToHub(action);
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
      if (result.ok && action.method === "mcp.add") forgetUnfinishedServer(source);
      if (!result.ok && result.failure.code === "uncertain") markLost(source, target, store);
      if (!alive.current || source.getConnection() !== target.connection || signal.aborted)
        return stale;
      if (result.ok) {
        show(savedLine(action));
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
      markLost(source, target, store);
      return;
    } finally {
      store.set(key, false);
    }
  }
  function disabled(key: string, method: Action["method"]) {
    return waiting || store.pending.has(key) || blocked(method);
  }
  function server(row: McpServer) {
    const { id } = row;
    const rules = switches.filter((change) => change.server === id);
    const only =
      rules.length === 1 && !row.enabled && rules[0]?.scope === "project" && rules[0].on
        ? rules[0]
        : undefined;
    const access = only
      ? `Only in ${projects.find((p) => p.id === only.id)?.name ?? only.id}`
      : rules.length
        ? "Custom access"
        : row.enabled
          ? "All folders"
          : "Off";
    const move = history?.moved.find((one) => one.server === id);
    const suppressed = history?.suppressed.includes(id) === true;
    const notice = history?.review.includes(id)
      ? "This server changed. The move stopped. Review the copy on the hub."
      : suppressed
        ? "Off here, even for folders set to On."
        : undefined;
    return (
      <ServerRow
        key={id}
        row={row}
        access={access}
        machine={name}
        pending={store.pending.has(id)}
        disabled={(method) => disabled(id, method)}
        open={open}
        isShared={!!place?.isHub && !!place.hub.shared?.some((one) => one.server === id)}
        moved={
          <>
            {notice && <p className="pb-2 pl-9.5 text-small">{notice}</p>}
            {local && canUseHub && !move && (
              <div className="pl-9.5">
                <Button aria-label={`Move ${row.name} to the hub`} onClick={() => sendToHub(row)}>
                  Move to the hub
                </Button>
              </div>
            )}
            {place && (
              <MovedLine place={place} server={row} remove={() => open({ kind: "remove", row })} />
            )}
          </>
        }
        offers={
          <>
            <Offers
              server={row}
              moved={move?.done === true || suppressed}
              projects={projects}
              agents={agents}
              switches={switches}
              disabled={(method) => disabled(id, method)}
              review={(offer) => open({ kind: "offer", offer, row })}
            />
            {place?.isHub && (
              <SharedFromHere place={place} server={row} share={() => sendToHub(row)} />
            )}
          </>
        }
      />
    );
  }
  const visible =
    place?.isHub && place.hub.shared
      ? servers.filter((row) => local !== !!place.hub.shared?.some((one) => one.server === row.id))
      : servers;
  const full = servers.length >= maxMcpServers;
  return (
    <>
      {!local && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-52 flex-1 text-small text-muted">
              {!place &&
                "Extra tools for agents. Sign in once for all of them. A hub can hold MCP servers for all your computers."}
            </p>
            <div className="ml-auto flex items-center gap-2">
              <Transfers
                hub={place?.isHub ? place : undefined}
                name={name}
                id={id}
                target={target}
                disabled={disabled("", "mcp.add") || full}
              />
              <Button
                variant="primary"
                icon={<Plus aria-hidden />}
                aria-label="Add a server"
                disabled={disabled("", "mcp.add") || (full && !canUseHub)}
                onClick={() => open({ kind: "edit" })}
              >
                Add
              </Button>
            </div>
          </div>
          {full && (
            <p>
              The list is full with {maxMcpServers} servers.{" "}
              {canUseHub
                ? "Choose another computer under More when adding."
                : "Remove one to add another."}
            </p>
          )}
        </>
      )}
      {list.status === "loading" && <p>Loading agents…</p>}
      {list.status === "failed" && (
        <p role="alert">
          <Text value={list.message} /> <Button onClick={reload}>Retry agents</Button>
        </p>
      )}
      {store.pending.has("") && <p role="status">Adding server…</p>}
      {store.unconfirmed && !waiting && (
        <p role="status">
          It is not certain that the last change was made. Check the list before you try again.{" "}
          <Button onClick={() => store.dismiss()}>Dismiss</Button>
        </p>
      )}
      {(notice || waiting) && (
        <p role="status">
          <Text value={waiting ? uncertain : notice} />
          {waiting && source.reloadDirectory && (
            <Button onClick={source.reloadDirectory}>Reload</Button>
          )}
        </p>
      )}
      {history && (!place?.isHub || local) && (
        <RanForOthers
          names={history.before.flatMap(
            (one) => servers.find((server) => server.id === one)?.name ?? [],
          )}
          computer={inSentence(name)}
          isHub={!!place?.isHub}
          dismiss={history.dismiss}
        />
      )}
      {(!local || visible.length > 0) && (
        <SettingsGroup label="Servers" {...(local && { title: inSentence(name) })}>
          {visible.length ? (
            visible.map(server)
          ) : (
            <p className="px-3.5 py-1.5 text-muted">No servers yet.</p>
          )}
        </SettingsGroup>
      )}
      {place &&
        !place.isHub &&
        (!place.problem ||
          !!place.here?.servers.length ||
          place.outdated === place.computer.id) && (
          <>
            {!place.problem && (
              <Button aria-expanded={expanded} onClick={() => expand(!expanded)}>
                Use on {inSentence(name)}
              </Button>
            )}
            {(expanded || place.problem) && (
              <HubServers
                place={place}
                directory={target.directory}
                projects={projects}
                agents={agents}
              />
            )}
          </>
        )}
      {current && (
        <Actions
          selection={current.selection}
          machine={current.machine}
          place={canUseHub ? place : undefined}
          conflict={conflict()}
          close={() => select(null)}
          opener={current.opener}
          run={run}
        />
      )}
      {toHub && place && (
        <ToHub
          place={place}
          server={toHub}
          close={() => sendToHub(undefined)}
          done={(line) => {
            sendToHub(undefined);
            show(line);
          }}
        />
      )}
    </>
  );
}
