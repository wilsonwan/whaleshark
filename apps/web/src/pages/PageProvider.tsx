import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useMachines } from "../machines/context";
import {
  connectionId,
  useSource,
  useConnection,
  useSourceState,
  type Session,
  splitId,
} from "../sessions";
import { VisualsContext } from "./context";
import type { DesktopPages } from "./desktop";
import { FullScreen } from "./FullScreen";
import { sendStyle } from "./style";
import { Visuals } from "./visuals";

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
  const connected = connectionId(connection);
  const machine = connection.source === "server" ? connection.state.machine : "local";
  const { machines } = useMachines();
  const [saved] = useState(() => new Map<string, Visuals>());
  const id =
    session && (!machines.length || machines.some((m) => m.id === machine && m.active))
      ? session.id
      : null;
  const key = JSON.stringify([machine, id]);
  const visuals = useMemo(
    () =>
      id === null || machine === null
        ? null
        : (saved.get(key) ??
          new Visuals(machine, id, desktop, source.forMachine ? splitId(id)?.id : id)),
    [id, machine, desktop, key, saved, source],
  );
  useLayoutEffect(() => desktop && sendStyle(desktop), [desktop]);
  useLayoutEffect(() => {
    if (!visuals) return;
    saved.set(key, visuals);
    return visuals.attach(source);
  }, [visuals, source, key, saved]);
  useLayoutEffect(() => {
    if (connected !== null) visuals?.resume();
  }, [visuals, connected]);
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
  return (
    <VisualsContext.Provider value={visuals}>
      {children}
      <FullScreen />
    </VisualsContext.Provider>
  );
}
