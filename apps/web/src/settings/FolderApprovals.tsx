import { folderApprovalsFeature, type FolderApproval } from "@whaleshark/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  hasFeature,
  ready,
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
} from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/Select";
import { SettingsGroup } from "./SettingsGroup";
import { useTargets } from "./scope";

export function supportsApprovals(connection: ConnectionStatus) {
  return (
    hasFeature(connection, folderApprovalsFeature) ||
    (connection.source === "server" &&
      connection.state.state !== "connected" &&
      connection.lastFeatures?.includes(folderApprovalsFeature))
  );
}

export function ApprovalSettings() {
  const targets = useTargets(false);
  const [opened, setOpened] = useState<string | null>(null);
  return targets.map(({ source, machine, connection, name }) => {
    if (!supportsApprovals(connection)) return null;
    const id = machine ?? "";
    const expanded = opened === id;
    return (
      <SourceProvider source={source} key={id}>
        <SettingsGroup
          title="Folder approvals"
          caption={targets.length > 1 ? name : undefined}
          actions={
            <Button aria-expanded={expanded} onClick={() => setOpened(expanded ? null : id)}>
              {expanded ? "Hide approvals" : "Review approvals"}
            </Button>
          }
        >
          {expanded && <FolderApprovals />}
        </SettingsGroup>
      </SourceProvider>
    );
  });
}

export function FolderApprovals({ project = "" }: { project?: string }) {
  const source = useSource();
  const connection = useConnection();
  const connected = ready(connection) && hasFeature(connection, folderApprovalsFeature);
  const projects = useSourceState()?.projects ?? [];
  const [filter, setFilter] = useState(project);
  const [rows, setRows] = useState<FolderApproval[]>([]);
  const [pending, setPending] = useState(true);
  const [failure, setFailure] = useState<{ message: string; ids?: string[] }>();
  const [confirm, setConfirm] = useState(false);
  const generation = useRef(0);
  const folders = new Map(
    projects.filter((p) => !p.withoutFolder).map((p) => [p.id, p.name + " · " + p.path]),
  );
  for (const row of rows) if (!folders.has(row.project)) folders.set(row.project, row.path);
  const shown = rows.filter((row) => !filter || row.project === filter);
  const locked = pending || !connected;
  const scope = filter ? folders.get(filter) : "all folders";

  const refresh = useCallback(
    async (ids?: string[]) => {
      const current = ++generation.current;
      setPending(true);
      setFailure(undefined);
      setConfirm(false);
      if (ids) {
        const change = await source.revokeFolderApprovals(ids);
        if (generation.current !== current) return;
        if (!change.ok) {
          setFailure({ message: change.failure.message, ids });
          setPending(false);
          return;
        }
        setRows((previous) => previous.filter((row) => !ids.includes(row.id)));
      }
      const next = await source.listFolderApprovals();
      if (generation.current !== current) return;
      if (next.ok) setRows(next.value);
      else setFailure({ message: next.failure.message });
      setPending(false);
    },
    [source],
  );

  const invalidate = useCallback(() => {
    generation.current++;
  }, []);

  useEffect(() => {
    if (connected) void refresh();
    return invalidate;
  }, [connected, invalidate, refresh]);

  return (
    <div
      className="flex min-w-0 flex-col gap-3 px-3.5 py-3"
      role="group"
      aria-label="Saved folder approvals"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select
          aria-label="Filter by folder"
          className="min-w-0 max-w-full"
          wrap
          items={[
            { value: "", label: "All folders" },
            ...Array.from(folders, ([value, label]) => ({ value, label })),
          ]}
          value={filter}
          disabled={locked}
          onValueChange={(value) => {
            setFilter(value);
            setConfirm(false);
            if (failure?.ids) setFailure(undefined);
          }}
        />
        {shown.length > 0 && !confirm && (
          <Button disabled={locked} onClick={() => setConfirm(true)}>
            Revoke all shown
          </Button>
        )}
      </div>
      {!connected ? (
        <p role="status">Disconnected. Reconnect to review approvals.</p>
      ) : pending ? (
        <p role="status">Loading folder approvals…</p>
      ) : failure ? (
        <div role="alert" className="flex items-center justify-between gap-2 wrap-anywhere">
          {failure.message}
          <Button onClick={() => void refresh(failure.ids)}>Retry</Button>
        </div>
      ) : !shown.length ? (
        <p className="text-muted">
          Approvals saved for a folder will appear here. You can take them back at any time.
        </p>
      ) : null}
      {confirm && connected && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 wrap-anywhere">
            Revoke {shown.length} {shown.length === 1 ? "approval" : "approvals"} in {scope}?
          </p>
          <Button onClick={() => setConfirm(false)}>Cancel</Button>
          <Button disabled={locked} onClick={() => void refresh(shown.map((row) => row.id))}>
            Confirm revocation
          </Button>
        </div>
      )}
      {shown.map(({ id, project, path, agent, createdAt, rule }) => (
        <div key={id} className="flex min-w-0 flex-col gap-1 wrap-anywhere">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 font-medium">
              {agent} · {projects.find((p) => p.id === project)?.name ?? path}
            </span>
            <Button disabled={locked} onClick={() => void refresh([id])}>
              Revoke
            </Button>
          </div>
          <span className="text-small whitespace-pre-wrap text-muted">
            <Revealed text={path} /> · {new Date(createdAt).toLocaleString()}
          </span>
          <pre className="rounded-row bg-control px-3 py-2 font-code text-code whitespace-pre-wrap wrap-anywhere">
            <Revealed
              text={
                rule.kind === "command"
                  ? rule.ordinaryArguments
                    ? "ls * (one ls command with ordinary arguments)"
                    : rule.command
                  : rule.tool + " from " + rule.server + "\n" + rule.input
              }
            />
          </pre>
        </div>
      ))}
    </div>
  );
}
