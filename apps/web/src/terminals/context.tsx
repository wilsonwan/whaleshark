import {
  createContext,
  useContext,
  useMemo,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { FolderCommand, Terminal } from "@whaleshark/protocol";
import { machineOf } from "../composer/drafts";
import { composerOf } from "../composer/focus";
import { endCommandPages } from "../browser";
import { getLayout, toggleBottom } from "../layout/layout";
import { openedSession } from "../sessions/current";
import { useSource } from "../sessions";
import { overlayOpen } from "../shell/overlays";
import { focusPage } from "../ui/focus-page";
import { sameTerminal, type Selection, type TerminalList } from "./list";
import { createMockTerminalSource } from "./mock-source";
import type { TerminalSource } from "./source";

function windowTerminals(source: TerminalSource) {
  const selections = new Map<string, Selection>();
  return {
    source,
    stop() {
      for (const selection of selections.values())
        for (const queue of selection.inputs?.values() ?? []) queue.stop();
    },
    selection(key: string) {
      let selected = selections.get(key);
      if (!selected) {
        selected = {};
        selections.set(key, selected);
      }
      return selected;
    },
    shown: undefined as TerminalList | undefined,
    request: undefined as
      | { key: string; connection: number; create: "always" | "empty" | FolderCommand }
      | undefined,
    previous: null as HTMLElement | null,
    focus: undefined as (() => boolean) | undefined,
  };
}
type WindowTerminals = ReturnType<typeof windowTerminals>;
let current: WindowTerminals | undefined;
const Context = createContext<WindowTerminals | null>(null);
export function TerminalProvider({
  source,
  children,
}: {
  source?: TerminalSource;
  children: ReactNode;
}) {
  const sessions = useSource();
  const value = useMemo(
    () => windowTerminals(source ?? createMockTerminalSource(sessions)),
    [source, sessions],
  );
  useLayoutEffect(() => {
    current = value;
    return () => {
      value.stop();
      current = undefined;
    };
  }, [value]);
  useLayoutEffect(() => endCommandPages, []);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export const useTerminals = () => useContext(Context)!;
export const viewKey = (machine: string, id: string) => JSON.stringify([machine, id]);
export function canCreate() {
  const state = current?.shown?.state;
  if (state?.starting || state?.listing) return false;
  const opened = openedSession();
  if (!opened || opened.session.archivedAt !== null) return false;
  const status = opened.source.getConnection();
  return status.source === "sample" || (status.live && status.state.state === "connected");
}
const noSubscription = () => () => {};
export function useCanCreate() {
  return useSyncExternalStore(current?.shown?.subscribe ?? noSubscription, canCreate);
}
export const canClose = () => !!current?.shown?.state.selected && !!current.shown.state.port;
export const canSwitch = () => (current?.shown?.state.records.length ?? 0) > 1;
const terminalInput = () => document.querySelector<HTMLTextAreaElement>("[data-terminal-input]");
export function closeTerminal() {
  const list = current?.shown;
  if (list?.state.selected) void closeAndMoveFocus(list, list.state.selected);
}
/**
  Closes a terminal, or asks first. When the shown one is gone and the focus was in it, the message
  box gets the focus, or what covers it, and then the terminal that is shown next, as soon as it can
  be typed in.
*/
export async function closeAndMoveFocus(list: TerminalList, terminal: Terminal, confirmed = false) {
  const wasShown = list.state.selected?.id === terminal.id;
  const input = terminalInput();
  await list.close(terminal, confirmed);
  const { records, selected } = list.state;
  if (!wasShown || list !== current?.shown || records.some((t) => sameTerminal(t, terminal)))
    return;
  const focused = document.activeElement;
  if (focused !== document.body && !focused?.matches("[data-terminal-input]")) return;
  const next = terminalInput();
  if (next && next !== input) return next.focus();
  const opened = openedSession();
  focusPage(opened && composerOf(opened.session.id));
  if (selected && selected.state !== "lost") requestFocus();
}
export function requestFocus() {
  if (!current) return;
  const before = document.activeElement;
  current.focus = () =>
    !overlayOpen() &&
    !document.querySelector('[role="dialog"]:not([data-ending-style])') &&
    (document.activeElement === before ||
      (document.activeElement === document.body &&
        (!before?.isConnected || !!before.closest('[inert], [data-region="bottom"]'))));
}
export function switchTerminal(direction: number) {
  const list = current?.shown;
  if (!list) return;
  const { records, selected } = list.state;
  const index = records.findIndex((t) => t === selected);
  requestFocus();
  list.select(records[(index + direction + records.length) % records.length]!.id);
}

export function terminalFocus() {
  if (!getLayout().state.bottom) {
    const previous = current?.previous;
    const opened = openedSession();
    return previous?.isConnected && !previous.closest("[inert]")
      ? previous
      : opened && composerOf(opened.session.id);
  }
  if (current?.shown?.state.starting) return null;
  return terminalInput();
}
export function showTerminals(create: boolean | FolderCommand = false) {
  const opened = openedSession();
  if (current) {
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      !document.activeElement.closest('[role="dialog"]')
    )
      current.previous = document.activeElement;
    if (opened) {
      requestFocus();
    }
    if (opened && canCreate()) {
      const status = opened.source.getConnection();
      const connection =
        status.source === "server" && status.state.state === "connected"
          ? status.state.connection
          : 0;
      current.request = {
        key: viewKey(machineOf(status), opened.session.id),
        connection,
        create: create === true ? "always" : create || "empty",
      };
    }
  }
  if (!getLayout().state.bottom) toggleBottom();
}
export function openTerminals() {
  if (!getLayout().state.bottom) showTerminals();
}
/** Shows a terminal of the session that is open, by its id. */
export function showTerminal(id: string) {
  const opened = openedSession();
  if (getLayout().state.bottom && current?.shown) {
    requestFocus();
    current.shown.select(id);
  } else if (opened && current) {
    current.selection(viewKey(machineOf(opened.source.getConnection()), opened.session.id)).id = id;
    if (getLayout().state.bottom) requestFocus();
    else showTerminals();
  }
}
export function newTerminal() {
  startTerminal();
}
export function startTerminal(command?: FolderCommand) {
  if (!getLayout().state.bottom || !current?.shown) showTerminals(command ?? true);
  else {
    requestFocus();
    void current.shown.create(command);
  }
}
export function toggleTerminals() {
  if (!getLayout().state.bottom) return showTerminals();
  const previous = current?.previous;
  const active = document.activeElement;
  if (current) {
    current.request = undefined;
    current.focus = undefined;
    if (!overlayOpen()) current.previous = null;
  }
  if (!overlayOpen() && active?.closest('[data-region="bottom"]')) {
    const opened = openedSession();
    (previous?.isConnected && !previous.closest("[inert]")
      ? previous
      : opened && composerOf(opened.session.id)
    )?.focus();
  }
  toggleBottom();
}
