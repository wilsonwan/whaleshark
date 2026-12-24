import { createContext, useContext, useMemo, useLayoutEffect, type ReactNode } from "react";
import { machineOf } from "../composer/drafts";
import { composerOf } from "../composer/focus";
import { getLayout, toggleBottom } from "../layout/layout";
import { openedSession } from "../sessions/current";
import { useSource } from "../sessions";
import { overlayOpen } from "../shell/overlays";
import type { Selection, TerminalList } from "./list";
import { createMockTerminalSource } from "./mock-source";
import type { TerminalSource } from "./source";

function windowTerminals(source: TerminalSource) {
  const selections = new Map<string, Selection>();
  return {
    source,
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
      | { key: string; connection: number; create: "always" | "empty" }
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
      current = undefined;
    };
  }, [value]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export const useTerminals = () => useContext(Context)!;
export const viewKey = (machine: string, id: string) => JSON.stringify([machine, id]);
export function canCreate() {
  const opened = openedSession();
  if (!opened || opened.session.archivedAt !== null) return false;
  const status = opened.source.getConnection();
  return status.source === "sample" || (status.live && status.state.state === "connected");
}
export const canClose = () => !!current?.shown?.state.selected && !!current.shown.state.port;
export const canSwitch = () => (current?.shown?.state.records.length ?? 0) > 1;
export function closeTerminal() {
  const list = current?.shown;
  if (list?.state.selected) void list.close(list.state.selected);
}
export function requestFocus() {
  if (!current) return;
  const before = document.activeElement;
  current.focus = () =>
    !overlayOpen() &&
    !document.querySelector('[role="dialog"]:not([data-ending-style])') &&
    (document.activeElement === before ||
      (document.activeElement === document.body &&
        (!before?.isConnected || !!before.closest('[data-region="bottom"]'))));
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
  return document.querySelector<HTMLTextAreaElement>("[data-terminal-input]");
}
export function showTerminals(create = false) {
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
        create: create ? "always" : "empty",
      };
    }
  }
  toggleBottom();
}
export function openTerminals() {
  if (!getLayout().state.bottom) showTerminals();
}
export function newTerminal() {
  if (!getLayout().state.bottom) showTerminals(true);
  else if (current?.shown) {
    requestFocus();
    void current.shown.create();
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
