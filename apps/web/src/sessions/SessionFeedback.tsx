import {
  restartAgentFeature,
  runningBackground,
  sessionFolderMoveFeature,
} from "@whaleshark/protocol";
import { type ReactNode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { SubagentItem } from "../timeline";
import { restartBlock } from "./agent-restart";
import { useSource, type SessionSource } from "./data";
import type { Session } from "./model";
import { hasFeature, ready } from "./ready";
import { splitId } from "./whole-id";

interface Target {
  source: SessionSource;
  session: Session;
}

interface Notice {
  message: string;
  failed?: boolean;
}

interface RestartBlock {
  source: SessionSource;
  id: string;
  reason: "pending" | "subagent";
}

const listeners = new Set<() => void>();
let blocks: RestartBlock[] = [];
let show: ((notice: Notice | undefined) => void) | undefined;

function update(next: RestartBlock[]) {
  blocks = next;
  for (const listener of listeners) listener();
}

function blockRestart(block: RestartBlock) {
  update([...blocks, block]);
  return () => update(blocks.filter((entry) => entry !== block));
}

export function useRemoteSubagent(session: Session, tasks: readonly SubagentItem[]) {
  const root = useSource();
  const source = root.forMachine?.(session.machine) ?? root;
  const running = tasks.some((task) => task.on && task.status === "running");
  useLayoutEffect(() => {
    if (running) return blockRestart({ source, id: session.id, reason: "subagent" });
  }, [source, session.id, running]);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const noSubscription = () => () => {};
const restartBlocks = () => blocks;

export function useAgentRestarts(source: SessionSource | undefined) {
  useSyncExternalStore(subscribe, restartBlocks, restartBlocks);
  const connection = () => source?.getConnection();
  useSyncExternalStore(source?.subscribeConnection ?? noSubscription, connection, connection);
  const projects = () => source?.missions?.missions();
  useSyncExternalStore(source?.missions?.subscribe ?? noSubscription, projects, projects);
}

export async function copySessionId({ source, session }: Target) {
  const id = source.forMachine ? splitId(session.id)?.id : session.id;
  const report = show;
  report?.(undefined);
  try {
    await navigator.clipboard.writeText(id ?? session.id);
    report?.({ message: "Session ID copied." });
  } catch {
    report?.({ message: "Could not copy the session ID. Try again.", failed: true });
  }
}

export function restartAction(target: Target | null) {
  if (!target) return;
  const { session, source } = target;
  const connection = source.getConnection();
  if (
    !hasFeature(connection, restartAgentFeature) &&
    !(
      connection.source === "server" &&
      connection.state.state !== "connected" &&
      connection.lastFeatures?.includes(restartAgentFeature)
    )
  )
    return;
  const blocked = (reason: RestartBlock["reason"]) =>
    blocks.some(
      (block) => block.source === source && block.id === session.id && block.reason === reason,
    );
  const refusal = blocked("pending")
    ? "Waiting for the server…"
    : !ready(connection)
      ? "Reconnect to restart the agent."
      : restartBlock(session, source.getState()?.sessions, source.missions, blocked("subagent"));
  return { refusal };
}

export async function restartAgent(target: Target | null) {
  const action = restartAction(target);
  if (!target || !action || action.refusal) return;
  const report = show;
  report?.(undefined);
  const release = blockRestart({ source: target.source, id: target.session.id, reason: "pending" });
  try {
    const result = await target.source.restartAgent(target.session.id);
    report?.(
      result.ok
        ? {
            message: "Your next message will restart the agent and continue the same conversation.",
          }
        : { message: result.failure.message, failed: true },
    );
  } catch {
    report?.({ message: "Could not restart the agent. Try again.", failed: true });
  } finally {
    release();
  }
}

export function canMoveFolder(row: Session, source: SessionSource) {
  const connection = source.getConnection();
  return (
    row.archivedAt === null &&
    !row.parent &&
    !row.startedBy &&
    !row.schedule &&
    !row.automation &&
    !row.mission &&
    ready(connection) &&
    hasFeature(connection, sessionFolderMoveFeature)
  );
}

export function waitForAgent(row: Session) {
  return (
    row.state === "working" ||
    row.state === "needs-you" ||
    !!row.hold ||
    !!row.unconfirmedCommands ||
    !!row.hasRunningSubagents ||
    runningBackground(row).length > 0
  );
}

let pickFolder: ((picker: ReactNode) => void) | undefined;
let pickerOpen = false;
export const folderPickerOpen = () => pickerOpen;

export function showFolderPicker(picker: ReactNode) {
  if (!pickFolder || pickerOpen) return;
  pickerOpen = true;
  pickFolder(picker);
}

export function closeFolderPicker(name?: string) {
  pickerOpen = false;
  pickFolder?.(null);
  if (name) show?.({ message: "Moved to " + name + "." });
}

export function SessionFeedback() {
  const [folder, setFolder] = useState<ReactNode>();
  const [notice, setNotice] = useState<Notice>();
  useEffect(() => {
    pickFolder = setFolder;
    show = setNotice;
    return () => {
      if (pickFolder === setFolder) {
        pickFolder = undefined;
        pickerOpen = false;
      }
      if (show === setNotice) show = undefined;
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), notice.failed ? 7000 : 4500);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    <>
      {folder}
      <div className="pointer-events-none fixed bottom-4 left-1/2 z-50 w-max max-w-[90vw] -translate-x-1/2">
        <div aria-live="polite">
          {notice && !notice.failed && (
            <p
              role="status"
              className="floating-layer max-w-lg rounded-card p-3 text-small wrap-anywhere"
            >
              {notice.message}
            </p>
          )}
        </div>
        {notice?.failed && (
          <p
            role="alert"
            className="floating-layer max-w-lg rounded-card p-3 text-small wrap-anywhere text-error"
          >
            {notice.message}
          </p>
        )}
      </div>
    </>
  );
}
