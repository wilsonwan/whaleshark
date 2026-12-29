import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useDesktop } from "../connection";
import { useMachines } from "../machines/context";
import { connectionId, useSource, useConnection, type Session, splitId } from "../sessions";
import { useVisuals, VisualsContext } from "./context";
import type { DesktopPages } from "./desktop";
import { FullScreen } from "./FullScreen";
import { sendStyle } from "./style";
import { Visuals } from "./visuals";

export function PageProvider({
  desktop,
  session,
  hasPane = true,
  visible = true,
  children,
}: {
  desktop?: DesktopPages;
  session: Session | null;
  /** Whether the tools pane belongs to the session. It does not in a project. */
  hasPane?: boolean;
  visible?: boolean;
  children: ReactNode;
}) {
  const source = useSource();
  const connection = useConnection();
  const connected = connectionId(connection);
  const reached = connection.source === "server" ? connection.state.machine : "local";
  const machine = !hasPane && session && reached !== null ? session.machine : reached;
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
  useLayoutEffect(() => (hasPane && desktop ? sendStyle(desktop) : undefined), [desktop, hasPane]);
  useLayoutEffect(() => {
    if (!visuals) return;
    saved.set(key, visuals);
    return visuals.attach(source, hasPane);
  }, [visuals, source, key, saved, hasPane]);
  useLayoutEffect(() => visuals?.see(visible), [visuals, visible]);
  useLayoutEffect(() => {
    if (connected !== null) visuals?.resume();
  }, [visuals, connected]);
  useLayoutEffect(() => {
    const forget = () => {
      const state = source.getState();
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
    };
    forget();
    return source.subscribe(forget);
  }, [machine, machines, saved, source]);
  return (
    <VisualsContext.Provider value={visuals}>
      {children}
      <FullScreen />
    </VisualsContext.Provider>
  );
}

/** The visuals of a conversation in a project, beside which others may stand. */
export function VisualsInProject({
  session,
  visible,
  children,
}: {
  session: Session;
  visible: boolean;
  children: ReactNode;
}) {
  const { pages } = useDesktop();
  return (
    <PageProvider
      {...(pages && { desktop: pages })}
      session={session}
      hasPane={false}
      visible={visible}
    >
      {children}
    </PageProvider>
  );
}

/** The visuals of this session for what is inside, also where those around belong to another one. */
export function VisualsOf({ session, children }: { session: Session; children: ReactNode }) {
  if (useVisuals()?.session === session.id) return children;
  return (
    <VisualsInProject session={session} visible>
      {children}
    </VisualsInProject>
  );
}
