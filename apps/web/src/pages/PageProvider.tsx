import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useMachines } from "../machines/context";
import { useSource, useConnection, useSourceState } from "../sessions/data";
import type { Session } from "../sessions/model";
import type { DesktopPages } from "./desktop";
import { splitId } from "../sessions/whole-id";
import { PageTabs } from "./tabs";

const Context = createContext<PageTabs | null>(null);
export const usePageTabs = () => useContext(Context);

export function PageProvider({
  desktop,
  session,
  children,
}: {
  desktop?: DesktopPages;
  session: Session | null;
  children: ReactNode;
}) {
  const source = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const machine = connection.source === "server" ? connection.state.machine : "local";
  const { machines } = useMachines();
  const [saved] = useState(() => new Map<string, PageTabs>());
  const id =
    session?.archivedAt === null &&
    (!machines.length || machines.some((m) => m.id === machine && m.active))
      ? session.id
      : null;
  const key = JSON.stringify([machine, id]);
  const tabs = useMemo(
    () =>
      id === null || machine === null
        ? null
        : (saved.get(key) ??
          new PageTabs(machine, id, desktop, source.forMachine ? splitId(id)?.id : id)),
    [id, machine, desktop, key, saved, source],
  );
  useLayoutEffect(() => {
    if (!tabs) return;
    saved.set(key, tabs);
    return tabs.attach(source);
  }, [tabs, source, key, saved]);
  useLayoutEffect(() => {
    for (const [name, book] of saved) {
      if (
        (!source.forMachine && machine === null) ||
        (machines.length && !machines.some((m) => m.id === book.machine && m.active)) ||
        ((source.forMachine || book.machine === machine) &&
          state &&
          !state.sessions.some((s) => s.id === book.session && s.archivedAt === null))
      )
        saved.delete(name);
    }
  }, [state, machine, machines, saved, source]);
  return <Context.Provider value={tabs}>{children}</Context.Provider>;
}
