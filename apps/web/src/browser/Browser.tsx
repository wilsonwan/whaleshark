import { endCommandPage } from "./command-pages";
import { Pane } from "./Pane";
import { useAgentPage } from "./AgentPage";
import { List } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDesktop, UpdateHere } from "../connection";
import { useMachines, useMachinesStore } from "../machines/context";
import { useConnection, type Session, splitId } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import {
  windowsNotice,
  limits,
  reasons,
  type DesktopBrowser,
  type Snapshot,
  type Target,
  type Action,
} from "./desktop";

export function useBrowserTab(session: Session | null) {
  const desktop = useDesktop();
  const sample = useMachinesStore()?.sampleBrowser;
  const machine = useMachines().machines.find((m) => m.id === session?.machine);
  const pane = (desktop.browser ?? sample)?.pane;
  const route = machine?.route ?? (sample ? 1 : undefined);
  const id = session?.id;
  const agentPage = useAgentPage(id);
  const [shared, setShared] = useState<string>();
  useLayoutEffect(() => {
    setShared(undefined);
    const parsed = id && splitId(id);
    if (!parsed || !route || !machine?.active) return;
    return pane?.watch(
      { machine: parsed.machine, session: parsed.id, route },
      undefined,
      (view) => {
        setShared(
          view.sharing === "shared"
            ? view.actions
              ? "Shared with agent · read and control"
              : "Shared with agent · read only"
            : undefined,
        );
      },
    );
  }, [pane, id, route, machine?.active]);
  const label =
    agentPage?.sharing === "shared"
      ? agentPage.filming
        ? "Agent is recording a page"
        : "Agent is using a page"
      : shared;
  return {
    label: label ? <span className="text-accent">Browser · {label}</span> : "Browser",
    close() {
      const parsed = id && splitId(id);
      if (id) endCommandPage(id);
      if (parsed && route) pane?.closeTab({ machine: parsed.machine, session: parsed.id, route });
    },
  };
}

export function Browser({ session }: { session: Session | null }) {
  const desktop = useDesktop();
  const status = useConnection();
  const machine = useMachines().machines.find((m) => m.id === session?.machine);
  const sample = useMachinesStore()?.sampleBrowser;
  if (!session) return <p className="m-auto p-4 text-muted">Open a session to forward a port.</p>;

  const parsed = splitId(session.id);
  const route = machine?.route ?? (sample ? 1 : undefined);
  const browser = desktop.browser ?? sample;
  const connection =
    status.source === "server" &&
    status.state.state === "connected" &&
    status.state.machine === session.machine
      ? status.state.connection
      : null;
  const problem =
    session.archivedAt !== null
      ? reasons.archived
      : !machine?.active || !connection
        ? status.source === "server" && status.state.state === "needs-person"
          ? reasons["needs-person"]
          : reasons.offline
        : status.source === "server" && !status.live
          ? reasons.syncing
          : null;
  if (!browser || !parsed || parsed.machine !== session.machine || !route || !machine?.active)
    return (
      <div className="p-4 text-muted">
        <Button disabled>Forward a port</Button>
        <p>{problem ?? "Port forwarding is unavailable in this app."}</p>
      </div>
    );
  const target = { machine: parsed.machine, session: parsed.id, route };
  const local = session.machine === "local" && !desktop.linux;
  return (
    <Pane
      key={session.id + ":" + route}
      current={session}
      browser={browser}
      actions={
        browser === sample ||
        (status.source === "server" &&
          status.state.state === "connected" &&
          status.state.features.includes("clientRequests") &&
          status.state.features.includes("browserActions"))
      }
      negotiated={
        status.source === "server" &&
        status.state.state === "connected" &&
        status.state.features.includes("clientRequests")
      }
      target={target}
      problem={problem}
      connection={connection}
      sample={browser === sample}
      forwarded={!local}
    >
      {(onOpen) =>
        local ? (
          <p className="p-2 text-muted">
            {problem ?? "Ports on this computer need no forwarding."}
          </p>
        ) : (
          <Forwards
            onOpen={onOpen}
            key={route}
            browser={browser}
            target={target}
            problem={problem}
            connection={connection}
            sample={browser === sample}
          />
        )
      }
    </Pane>
  );
}

function Forwards({
  onOpen,
  browser,
  target,
  problem,
  connection,
  sample,
}: {
  onOpen: () => void;
  browser: DesktopBrowser;
  target: Target;
  problem: string | null;
  connection: number | null;
  sample: boolean;
}) {
  const { session, machine, route } = target;
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const [dialog, setDialog] = useState(false);
  const [port, setPort] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState(false);
  const [focus, setFocus] = useState<number>();
  const rows = useRef<HTMLUListElement>(null);
  const created = useRef<number | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  function createdControl() {
    return rows.current?.querySelector<HTMLButtonElement>(
      `[data-forward="${created.current}"] [data-close]`,
    );
  }
  useEffect(() => {
    let active = true;
    let revision = 0;
    let latest = 0;
    async function refresh() {
      const request = ++latest;
      const data = await browser.list({ machine, session, route });
      if (!active || request !== latest || (data && data.revision < revision)) return;
      if (data) revision = data.revision;
      setSnapshot(data ?? null);
    }
    const off = browser.onChange((next) => {
      if (next <= revision) return;
      revision = next;
      void refresh();
    });
    void refresh();
    return () => {
      active = false;
      off();
    };
  }, [browser, session, machine, route]);
  useEffect(() => {
    if (!focus || dialog) return;
    const row = rows.current?.querySelector<HTMLElement>(`[data-forward="${focus}"]`);
    if (row) {
      row.focus();
      setFocus(undefined);
    }
  }, [focus, snapshot, dialog]);
  const reason =
    problem ??
    (snapshot === null
      ? "Port forwarding is unavailable in this app."
      : snapshot?.reason
        ? reasons[snapshot.reason]
        : !snapshot || snapshot.connection !== connection
          ? reasons.syncing
          : null);
  const limit = snapshot?.limit ? limits[snapshot.limit] : null;
  useEffect(() => {
    if (dialog || !created.current || !snapshot?.rows.some((r) => r.id === created.current)) return;
    if (
      limit &&
      (document.activeElement === trigger.current || document.activeElement === document.body)
    ) {
      createdControl()?.focus();
      created.current = null;
    }
    if (!limit) created.current = null;
  }, [snapshot, dialog, limit]);
  async function act(action: Action) {
    setError(false);
    const id = await browser.act(target, action);
    if (!id) return setError(true);
    if (action.action === "create") {
      created.current = id;
      if (snapshot?.rows.some((row) => row.id === id)) setFocus(id);
      setDialog(false);
    }
  }
  const remote = Number(port);
  const valid = /^[0-9]{1,5}$/.test(port) && remote >= 1 && remote <= 65535;
  const failure = error ? (
    <p role="alert" className="text-error">
      Could not complete the port action. Check the connection and try again.
    </p>
  ) : null;
  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-auto p-3">
      <div className="flex items-center justify-between gap-2">
        <Dialog
          title="Forward a port"
          open={dialog}
          onOpenChange={(open) => {
            if (open) created.current = null;
            setDialog(open);
            setPort("");
            setInvalid(false);
            setError(false);
          }}
          finalFocus={() => {
            if (!reason && !limit) return true;
            const control = createdControl();
            created.current = null;
            return (
              control ?? rows.current?.querySelector<HTMLButtonElement>("[data-close]") ?? true
            );
          }}
          trigger={
            <Button ref={trigger} disabled={!!reason || !!limit}>
              Forward a port
            </Button>
          }
          description="Any program on this computer, including one running under another account, can use the port while it is open. There is no sign-in on the listener."
        >
          {snapshot?.windows && machine !== "local" && <p>{windowsNotice}</p>}
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!valid) return setInvalid(true);
              if (connection && !reason && !limit)
                void act({ action: "create", connection, remote });
            }}
          >
            <label>
              Remote port
              <Input
                inputMode="numeric"
                value={port}
                aria-invalid={invalid && !valid}
                onChange={(event) => {
                  setPort(event.target.value);
                  setInvalid(true);
                }}
              />
            </label>
            {invalid && !valid && (
              <p role="alert" className="text-error">
                Enter 1 to 5 digits from 0 to 9 for a port from 1 to 65535.
              </p>
            )}
            {reason || limit}
            {failure}
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setDialog(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={!!reason || !!limit}>
                Forward
              </Button>
            </div>
          </form>
        </Dialog>
        {snapshot && snapshot.rows.length > 1 && (
          <Menu
            align="end"
            trigger={<IconButton label="Jump to a forwarded port" icon={<List />} />}
          >
            {snapshot.rows.map((row) => (
              <MenuItem key={row.id} onClick={() => setFocus(row.id)}>
                Port {row.remote}
                {row.family && ` (IPv${row.family})`}
              </MenuItem>
            ))}
          </Menu>
        )}
      </div>
      {sample && <p className="text-muted">Sample only. No port or browser will open.</p>}
      {reason && (
        <p role="status" className="text-muted">
          {reason}
        </p>
      )}
      {reason === reasons.update && <UpdateHere machine={target.machine} />}
      {limit && <p role="status">{limit}</p>}
      {!dialog && failure}
      <ul ref={rows} className="flex flex-col gap-2">
        {snapshot?.rows.map((row) => {
          const { id, remote, generation } = row;
          const open = () => {
            if (!generation) return;
            onOpen();
            void act({ action: "open", id, generation });
          };
          const disabled = row.state !== "open" || !!reason;
          const close = () => void act({ action: "close", id });
          return (
            <li key={id} tabIndex={-1} data-forward={id} className="rounded-card bg-fill p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-code wrap-anywhere">
                  <Revealed text={snapshot.name} />:{remote}
                  {row.family && ` (IPv${row.family})`}
                  {row.local && ` → 127.0.0.1:${row.local}`}
                </span>
              </div>
              <p className="text-muted" role="status">
                {
                  { starting: "Starting", open: "Open", waiting: "Waiting", failed: "Failed" }[
                    row.state
                  ]
                }
              </p>
              {row.reason && (
                <p className="text-error" role="alert">
                  {reasons[row.reason]}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  aria-label={`Open in browser for port ${remote}`}
                  disabled={disabled}
                  onClick={open}
                >
                  Open in browser
                </Button>
                {row.state === "failed" && (
                  <Button
                    aria-label={`Retry port ${remote}`}
                    disabled={!!reason}
                    onClick={() => {
                      if (connection) void act({ action: "retry", id, connection });
                    }}
                  >
                    Retry
                  </Button>
                )}
                <Button data-close="" aria-label={`Close port ${remote}`} onClick={close}>
                  Close
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
